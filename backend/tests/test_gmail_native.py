import json
import time
from datetime import datetime, timedelta, timezone

from fastapi.testclient import TestClient

from backend import main
from backend.data_service import dataset, generate
from backend.gmail_native import GmailSession, NATIVE_LOCK
from backend.mail_scheduler import MailQueue


def test_native_batch_records_gmail_registration_without_local_send(tmp_path, monkeypatch):
    monkeypatch.setattr(main, 'DATA', tmp_path)
    monkeypatch.setattr(main, 'DB', tmp_path / 'test.sqlite3')
    session = GmailSession(tmp_path)
    session.root.mkdir()
    profile_name = 'profile-' + 'a' * 32
    (session.root / profile_name).mkdir()
    session.metadata.write_text(json.dumps({
        'profile': profile_name, 'expiresAt': time.time() + 3600,
    }), encoding='utf-8')
    seen = []

    def fake_register(data_dir, batch, profile, account, sender, due, zone, check_row):
        try:
            queue = MailQueue(data_dir)
            for item in queue.native_pending(batch):
                assert queue.native_claim(item['id'])
                assert not check_row(item)
                seen.append((account, sender, zone, json.loads(item['draft'])))
                queue.native_finish(item['id'], 'gmail-scheduled', 'Gmail confirmed Schedule send.')
        finally:
            NATIVE_LOCK.release()

    monkeypatch.setattr(main, 'register_batch', fake_register)
    client = TestClient(main.app, base_url='http://127.0.0.1:8000', headers={'X-LeadDesk': 'local'})
    link = generate('recipient@example.com', 'Subject', 'Body')
    other = generate('other@example.com', 'Excluded', 'Another row')
    d = main.save(dataset('test.csv', 'CSV', [(['Gmail'], {}), ([link], {}), ([other], {})], 1))
    payload = {
        'dataset': d['id'], 'rows': [d['rows'][0]['id']], 'column': d['columns'][0]['id'],
        'kind': 'gmail', 'excludeContacted': True,
    }
    preview = client.post('/api/mail/preview', json=payload).json()
    assert len(preview['drafts']) == 1
    request = {
        **payload, 'drafts': preview['drafts'], 'account': 'sender@example.com',
        'sender': 'alias@example.com', 'timezone': 'Asia/Karachi',
        'due': (datetime.now(timezone.utc) + timedelta(hours=1)).isoformat(),
        'requestId': 'native-test-batch-0001', 'confirm': True,
    }
    assert client.get('/api/mail/native/session').json()['active']
    assert client.post('/api/mail/native/schedule', json={**request, 'confirm': False}).status_code == 400
    result = client.post('/api/mail/native/schedule', json=request)
    assert result.status_code == 200, result.text
    assert result.json()['count'] == 1
    deadline = time.monotonic() + 5
    while NATIVE_LOCK.locked() and time.monotonic() < deadline:
        time.sleep(.01)
    assert len(seen) == 1
    assert seen[0][:3] == ('sender@example.com', 'alias@example.com', 'Asia/Karachi')
    assert seen[0][3]['to'] == ['recipient@example.com']
    queue = MailQueue(tmp_path)
    assert queue.list()[0]['status'] == 'gmail-scheduled'
    assert not queue.run_one(main.check_mail_row, main.mark_mail_sent)
    # Registration is not proof of delivery. Do not mark the row contacted.
    assert not main.get(d['id'])['rows'][0]['tracking']['contacted']
    assert client.post('/api/mail/native/schedule', json=request).status_code == 200
    assert len(seen) == 1
    assert client.post('/api/mail/native/schedule', json={**request, 'requestId': 'native-test-batch-0002'}).status_code == 400
    assert client.post('/api/mail/queue/native-test-batch-0001/cancel', json={}).json()['count'] == 0


def test_native_session_expiry_and_pending_registrations_are_recoverable(tmp_path):
    store = GmailSession(tmp_path)
    store.root.mkdir()
    profile_name = 'profile-' + 'b' * 32
    (store.root / profile_name).mkdir()
    store.metadata.write_text(json.dumps({
        'profile': profile_name, 'expiresAt': time.time() - 1,
    }), encoding='utf-8')
    assert not store.status()['active']
    queue = MailQueue(tmp_path)
    draft = {'row': 'r1', 'to': ['recipient@example.com'], 'cc': [], 'bcc': [], 'subject': 'Message', 'body': 'Body'}
    d = {'id': 'd1', 'name': 'Example'}
    queue.schedule(d, 'sender@example.com', 'sender@example.com', time.time() + 3600,
                   [draft], 'native-test-batch-0003', True, native=True)
    item = queue.native_pending('native-test-batch-0003')[0]
    assert queue.native_claim(item['id'])
    queue.recover_native()
    assert queue.list()[0]['status'] == 'gmail-uncertain'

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

    def fake_register(data_dir, batch, profile, account, sender, due, zone, check_row, mark_registered):
        try:
            queue = MailQueue(data_dir)
            for item in queue.native_pending(batch):
                assert queue.native_claim(item['id'])
                assert not check_row(item)
                seen.append((account, sender, zone, json.loads(item['draft'])))
                queue.native_finish(item['id'], 'gmail-scheduled', 'Gmail confirmed Schedule send.')
                mark_registered(item)
                queue.mark_native_contact_synced(item['id'])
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
    # Gmail confirmed registration; only the approved row is checked.
    tracked = main.get(d['id'])
    assert tracked['rows'][0]['tracking']['contacted']
    assert not tracked['rows'][1]['tracking']['contacted']
    assert tracked['rows'][0]['tracking']['lastContacted'] == ''
    assert not queue.unsynced_native_contacts()
    assert client.get(f"/api/datasets/{d['id']}/revision").json()['revision'] == tracked['revision']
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

def _native_drafts(*names):
    return [
        {'row': name, 'to': [name + '@example.com'], 'cc': [], 'bcc': [],
         'subject': name, 'body': 'Synthetic message'}
        for name in names
    ]


def test_native_registration_retries_and_keeps_processing_after_failure(tmp_path, monkeypatch):
    from backend import gmail_native

    queue = MailQueue(tmp_path)
    due = datetime.now(timezone.utc) + timedelta(hours=1)
    batch = 'native-retry-test-0001'
    drafts = _native_drafts('recover', 'uncertain', 'exhaust', 'last')
    queue.schedule({'id': 'd1', 'name': 'Example'}, 'sender@example.com', 'sender@example.com',
                   due.timestamp(), drafts, batch, True, native=True)
    attempts = {}
    waits = []
    marked = []
    browser = object()

    monkeypatch.setattr(gmail_native, 'start_browser', lambda *args: browser)
    monkeypatch.setattr(gmail_native, 'close_browser', lambda process: None)

    def send(process, command):
        assert process is browser
        name = command['draft']['subject']
        attempts[name] = attempts.get(name, 0) + 1
        if name == 'uncertain':
            return {'status': 'uncertain', 'detail': 'Check Gmail Scheduled.'}
        if name == 'exhaust' or (name == 'recover' and attempts[name] == 1):
            return {'status': 'failed', 'detail': 'Transient Gmail UI issue.'}
        return {'status': 'scheduled', 'detail': 'Confirmed by Gmail'}

    def wait(seconds):
        waits.append(seconds)
        assert any(row['status'] in ('gmail-retrying', 'gmail-uncertain') for row in queue.list())

    monkeypatch.setattr(gmail_native, 'send_command', send)
    monkeypatch.setattr(gmail_native.time, 'sleep', wait)
    assert NATIVE_LOCK.acquire(blocking=False)
    gmail_native.register_batch(tmp_path, batch, tmp_path, 'sender@example.com', 'sender@example.com',
                                due.isoformat(), 'UTC', lambda item: '', lambda item: marked.append(item['row_id']))
    assert not NATIVE_LOCK.locked()
    assert marked == ['recover', 'last']
    assert not queue.unsynced_native_contacts()
    assert attempts == {'recover': 2, 'uncertain': 1, 'exhaust': 3, 'last': 1}
    assert waits == [5, 5, 5, 5]
    statuses = {row['subject']: row['status'] for row in queue.list()}
    assert statuses == {'recover': 'gmail-scheduled', 'uncertain': 'gmail-uncertain',
                        'exhaust': 'gmail-failed', 'last': 'gmail-scheduled'}


def test_cancel_during_native_retry_wait_prevents_another_submission(tmp_path, monkeypatch):
    from backend import gmail_native

    queue = MailQueue(tmp_path)
    due = datetime.now(timezone.utc) + timedelta(hours=1)
    batch = 'native-retry-test-0002'
    queue.schedule({'id': 'd1', 'name': 'Example'}, 'sender@example.com', 'sender@example.com',
                   due.timestamp(), _native_drafts('first', 'second'), batch, True, native=True)
    submitted = []
    monkeypatch.setattr(gmail_native, 'start_browser', lambda *args: object())
    monkeypatch.setattr(gmail_native, 'close_browser', lambda process: None)

    def send(process, command):
        submitted.append(command['draft']['subject'])
        return {'status': 'failed', 'detail': 'Try again.'}

    monkeypatch.setattr(gmail_native, 'send_command', send)
    monkeypatch.setattr(gmail_native.time, 'sleep', lambda seconds: queue.cancel(batch))
    assert NATIVE_LOCK.acquire(blocking=False)
    gmail_native.register_batch(tmp_path, batch, tmp_path, 'sender@example.com', 'sender@example.com',
                                due.isoformat(), 'UTC', lambda item: '', lambda item: None)
    assert submitted == ['first']
    assert all(row['status'] == 'gmail-cancelled' for row in queue.list())


def test_manual_native_retry_requeues_only_definitive_failures(tmp_path, monkeypatch):
    monkeypatch.setattr(main, 'DATA', tmp_path)
    monkeypatch.setattr(main, 'DB', tmp_path / 'test.sqlite3')
    session = GmailSession(tmp_path)
    session.root.mkdir()
    profile_name = 'profile-' + 'c' * 32
    (session.root / profile_name).mkdir()
    session.metadata.write_text(json.dumps({
        'profile': profile_name, 'expiresAt': time.time() + 3600,
    }), encoding='utf-8')
    queue = MailQueue(tmp_path)
    batch = 'native-retry-test-0003'
    original = time.time() + 1200
    account = 'sender@example.com'
    queue.schedule({'id': 'test', 'name': 'Example'}, account, account, original,
                   _native_drafts('registered', 'unknown', 'stopped', 'cancelled', 'duplicate'),
                   batch, True, native=True)
    for item, status in zip(queue.native_pending(batch), (
        'gmail-scheduled', 'gmail-uncertain', 'gmail-failed', 'gmail-cancelled', 'gmail-failed'
    )):
        assert queue.native_claim(item['id'])
        queue.native_finish(item['id'], status)
    # A later registration of the same previously stopped email already succeeded.
    other_batch = 'native-retry-test-0004'
    queue.schedule({'id': 'test', 'name': 'Example'}, account, account, original,
                   _native_drafts('duplicate'), other_batch, True, native=True)
    duplicate = queue.native_pending(other_batch)[0]
    assert queue.native_claim(duplicate['id'])
    queue.native_finish(duplicate['id'], 'gmail-scheduled')
    seen = []

    def fake_register(data_dir, requested_batch, profile, sender_account, sender, due, zone, check_row, mark_registered):
        try:
            for item in queue.native_pending(requested_batch):
                seen.append(json.loads(item['draft'])['subject'])
                assert queue.native_claim(item['id'])
                queue.native_finish(item['id'], 'gmail-scheduled')
        finally:
            NATIVE_LOCK.release()

    monkeypatch.setattr(main, 'register_batch', fake_register)
    client = TestClient(main.app, base_url='http://127.0.0.1:8000', headers={'X-LeadDesk': 'local'})
    new_due = datetime.now(timezone.utc) + timedelta(hours=2)
    body = {'confirm': True, 'due': new_due.isoformat(), 'timezone': 'UTC'}
    endpoint = '/api/mail/native/queue/' + batch + '/retry'
    assert client.post(endpoint, json={**body, 'confirm': False}).status_code == 400
    result = client.post(endpoint, json=body)
    assert result.status_code == 200, result.text
    assert result.json()['count'] == 1
    deadline = time.monotonic() + 5
    while NATIVE_LOCK.locked() and time.monotonic() < deadline:
        time.sleep(.01)
    assert seen == ['stopped']
    rows = {row['subject']: row for row in queue.list() if row['batch'] == batch}
    assert rows['registered']['status'] == 'gmail-scheduled'
    assert rows['unknown']['status'] == 'gmail-uncertain'
    assert rows['cancelled']['status'] == 'gmail-cancelled'
    assert rows['duplicate']['status'] == 'gmail-skipped'
    assert rows['stopped']['status'] == 'gmail-scheduled'
    assert rows['stopped']['due'] == new_due.timestamp()


def test_reconcile_existing_gmail_confirmations_once_without_overwriting_manual_uncheck(tmp_path, monkeypatch):
    monkeypatch.setattr(main, 'DATA', tmp_path)
    monkeypatch.setattr(main, 'DB', tmp_path / 'test.sqlite3')
    d = main.save(dataset('test.csv', 'CSV', [(['Company'], {}), (['Confirmed'], {}),
                                               (['Uncertain'], {}), (['Failed'], {})], 1))
    drafts = _native_drafts('confirmed', 'uncertain', 'failed')
    for draft, row in zip(drafts, d['rows']):
        draft['row'] = row['id']
    # Two distinct approved drafts may target the same source row.
    drafts.append({**drafts[0], 'subject': 'Second message'})
    queue = MailQueue(tmp_path)
    batch = 'native-contact-backfill-0001'
    queue.schedule(d, 'sender@example.com', 'sender@example.com', time.time() + 3600,
                   drafts, batch, True, native=True)
    items = queue.native_pending(batch)
    for item, status in zip(items, ('gmail-scheduled', 'gmail-uncertain', 'gmail-failed')):
        assert queue.native_claim(item['id'])
        queue.native_finish(item['id'], status)
    assert main.reconcile_native_contacts() == 1
    tracked = main.get(d['id'])
    assert [row['tracking']['contacted'] for row in tracked['rows']] == [True, False, False]
    assert tracked['rows'][0]['tracking']['lastContacted'] == ''
    # The first confirmation must not make another approved draft in the same batch skip.
    assert main.check_mail_row(items[3]) == ''
    assert not queue.unsynced_native_contacts()
    tracked['rows'][0]['tracking']['contacted'] = False
    main.save(tracked, tracked['revision'])
    assert main.reconcile_native_contacts() == 0
    assert not main.get(d['id'])['rows'][0]['tracking']['contacted']

def test_conflicts_identify_each_matching_message_and_resolve_individually(tmp_path, monkeypatch):
    monkeypatch.setattr(main, 'DATA', tmp_path)
    monkeypatch.setattr(main, 'DB', tmp_path / 'test.sqlite3')
    session = GmailSession(tmp_path)
    session.root.mkdir()
    profile_name = 'profile-' + 'd' * 32
    (session.root / profile_name).mkdir()
    session.metadata.write_text(json.dumps({
        'profile': profile_name, 'expiresAt': time.time() + 3600,
    }), encoding='utf-8')
    client = TestClient(main.app, base_url='http://127.0.0.1:8000',
                        headers={'X-LeadDesk': 'local'})
    sender = 'sender@example.com'
    urls = [generate(name + '@example.com', 'Message for ' + name, 'Body')
            for name in ('scheduled', 'uncertain', 'new')]
    d = main.save(dataset('test.csv', 'CSV', [(['Gmail'], {}), *[([url], {}) for url in urls]], 1))
    payload = {'dataset': d['id'], 'rows': [r['id'] for r in d['rows']],
               'column': d['columns'][0]['id'], 'kind': 'gmail', 'excludeContacted': False}
    drafts = client.post('/api/mail/preview', json=payload).json()['drafts']
    queue = MailQueue(tmp_path)
    due = datetime.now(timezone.utc) + timedelta(hours=1)
    previous_batch = 'conflict-existing-0001'
    queue.schedule(d, sender, sender, due.timestamp(), drafts[:2], previous_batch, False, native=True)
    existing = queue.native_pending(previous_batch)
    for item, state in zip(existing, ('gmail-scheduled', 'gmail-uncertain')):
        assert queue.native_claim(item['id'])
        queue.native_finish(item['id'], state)

    check = client.post('/api/mail/conflicts', json={'drafts': drafts, 'sender': sender}).json()['conflicts']
    assert [conflict['index'] for conflict in check] == [0, 1]
    assert check[0]['matches'][0]['to'] == ['scheduled@example.com']
    assert check[0]['matches'][0]['subject'] == 'Message for scheduled'
    assert check[0]['matches'][0]['id'] == existing[0]['id']
    assert check[1]['matches'][0]['status'] == 'gmail-uncertain'
    assert check[1]['matches'][0]['due'] == due.timestamp()

    request = {**payload, 'drafts': drafts, 'sender': sender, 'account': sender,
               'due': due.isoformat(), 'timezone': 'UTC', 'confirm': True,
               'requestId': 'conflict-new-batch-0001'}
    conflict = client.post('/api/mail/native/schedule', json=request)
    assert conflict.status_code == 409
    assert conflict.json()['conflicts'] == check
    assert len(queue.list()) == 2

    endpoint = '/api/mail/queue/items/' + existing[1]['id'] + '/resolve'
    resolve = {'action': 'confirm-gmail-scheduled', 'expectedStatus': 'gmail-uncertain', 'confirm': True}
    assert client.post(endpoint, json={**resolve, 'confirm': False}).status_code == 400
    assert client.post(endpoint, json={**resolve, 'expectedStatus': 'gmail-failed'}).status_code == 400
    assert client.post(endpoint, json=resolve).json()['status'] == 'gmail-scheduled'
    assert main.get(d['id'])['rows'][1]['tracking']['contacted']
    # Confirmed cancellation clears the first matching record; the other remains protected.
    cancelled = client.post('/api/mail/queue/items/' + existing[0]['id'] + '/resolve', json={
        'action': 'confirm-gmail-cancelled', 'expectedStatus': 'gmail-scheduled', 'confirm': True,
    })
    assert cancelled.json()['status'] == 'gmail-cancelled'
    check = client.post('/api/mail/conflicts', json={'drafts': drafts, 'sender': sender}).json()['conflicts']
    assert [match['index'] for match in check] == [1]

    seen = []

    def register(data_dir, batch, profile, account, from_address, send_due, zone, check_row, mark_registered):
        try:
            for item in queue.native_pending(batch):
                seen.append(json.loads(item['draft'])['subject'])
                assert queue.native_claim(item['id'])
                queue.native_finish(item['id'], 'gmail-scheduled')
        finally:
            NATIVE_LOCK.release()

    monkeypatch.setattr(main, 'register_batch', register)
    # Dropping the confirmed matching draft permits the remaining valid subset.
    result = client.post('/api/mail/native/schedule', json={**request, 'drafts': [drafts[0], drafts[2]]})
    assert result.status_code == 200, result.text
    deadline = time.monotonic() + 5
    while NATIVE_LOCK.locked() and time.monotonic() < deadline:
        time.sleep(.01)
    assert seen == ['Message for scheduled', 'Message for new']


def test_conflict_detection_covers_duplicate_drafts_and_review_actions(tmp_path):
    queue = MailQueue(tmp_path)
    sender = 'sender@example.com'
    draft = _native_drafts('one')[0]
    duplicate = {**draft, 'row': 'another'}
    assert queue.conflicts([draft, duplicate], sender) == [
        {'index': 1, 'matches': [], 'duplicateOf': 0}
    ]
    due = time.time() + 3600
    queue.schedule({'id': 'd1', 'name': 'Example'}, sender, sender, due, [draft],
                   'conflict-actions-0001', True, native=True)
    item = queue.native_pending('conflict-actions-0001')[0]
    assert queue.resolve(item['id'], 'gmail-pending', 'cancel')['status'] == 'gmail-cancelled'
    assert not queue.conflicts([draft], sender)

    queue.schedule({'id': 'd1', 'name': 'Example'}, sender, sender, due, [draft],
                   'conflict-actions-0002', True, native=True)
    item = queue.native_pending('conflict-actions-0002')[0]
    assert queue.native_claim(item['id'])
    queue.native_finish(item['id'], 'gmail-uncertain')
    assert queue.resolve(item['id'], 'gmail-uncertain', 'confirm-gmail-not-registered')['status'] == 'gmail-failed'
    assert not queue.conflicts([draft], sender)

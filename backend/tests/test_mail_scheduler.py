import os
import sqlite3
import time
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from urllib.parse import urlencode
from xml.etree import ElementTree as ET

import pytest
from fastapi.testclient import TestClient

from backend import main, mail_scheduler
from backend.data_service import dataset, generate


pytestmark = pytest.mark.skipif(os.name != 'nt', reason='LeadDesk credentials use Windows DPAPI.')


@pytest.fixture
def local_mail(tmp_path, monkeypatch):
    monkeypatch.setattr(main, 'DB', tmp_path / 'test.sqlite3')
    monkeypatch.setattr(main, 'DATA', tmp_path)
    tasks = []
    monkeypatch.setattr(main, 'ensure_background_task', lambda folder: tasks.append(folder))
    sent = []

    class FakeSMTP:
        def __init__(self, host, port, timeout, context):
            assert (host, port) == ('smtp.gmail.com', 465)

        def login(self, account, password):
            assert account == 'sender@example.com'
            assert password == 'abcdefghijklmnop'

        def close(self):
            pass

        def send_message(self, message):
            sent.append(message)
            return {}

    monkeypatch.setattr(mail_scheduler.smtplib, 'SMTP_SSL', FakeSMTP)
    client = TestClient(main.app, base_url='http://127.0.0.1:8000',
                        headers={'X-LeadDesk': 'local'})
    return client, tasks, sent


def schedule_fixture(client, due, request_id='batch-example-0001'):
    url = generate('recipient@example.com', 'Test subject', 'A test message')
    url += '&' + urlencode({'cc': 'copy@example.com', 'bcc': 'hidden@example.com'})
    other = generate('other@example.com', 'Other subject', 'Excluded row')
    d = main.save(dataset('synthetic.csv', 'CSV', [
        (['Gmail'], {}), ([url], {}), ([other], {}),
    ], 1))
    payload = {'dataset': d['id'], 'rows': [d['rows'][0]['id']],
               'column': d['columns'][0]['id'], 'kind': 'gmail', 'excludeContacted': True}
    preview = client.post('/api/mail/preview', json=payload).json()
    assert len(preview['drafts']) == 1
    return d, {**payload, 'drafts': preview['drafts'], 'account': 'sender@example.com',
               'sender': 'alias@example.com', 'due': due, 'requestId': request_id, 'confirm': True}


def connect(client):
    result = client.post('/api/mail/credentials', json={
        'account': 'sender@example.com', 'appPassword': 'abcd efgh ijkl mnop',
    })
    assert result.status_code == 200
    assert result.json()[0]['account'] == 'sender@example.com'
    assert 'password' not in result.text
    assert 86395 < result.json()[0]['expiresAt'] - time.time() <= 86400


def test_persistent_schedule_and_encrypted_credentials(local_mail, tmp_path, monkeypatch):
    client, tasks, sent = local_mail
    connect(client)
    credential_db = tmp_path / 'mail-credentials.sqlite3'
    assert b'abcdefghijklmnop' not in credential_db.read_bytes()
    assert b'sender@example.com' not in credential_db.read_bytes()
    due = datetime.now(timezone.utc) + timedelta(minutes=10)
    d, request = schedule_fixture(client, due.isoformat())
    assert client.post('/api/mail/schedule', json={**request, 'confirm': False}).status_code == 400
    assert client.post('/api/mail/schedule', json={**request, 'drafts': []}).status_code == 400
    result = client.post('/api/mail/schedule', json=request)
    assert result.status_code == 200, result.text
    assert result.json()['count'] == 1
    assert client.post('/api/mail/schedule', json=request).json() == result.json()
    assert len(client.get('/api/mail/queue').json()) == 1
    assert tasks
    queue = mail_scheduler.MailQueue(tmp_path)
    assert not queue.run_one(main.check_mail_row, main.mark_mail_sent)
    assert sent == []

    monkeypatch.setattr(mail_scheduler.time, 'time', lambda: due.timestamp() + 1)
    # A fresh service instance reads the same persistent queue, as the task worker does.
    queue = mail_scheduler.MailQueue(tmp_path)
    assert queue.run_one(main.check_mail_row, main.mark_mail_sent)
    assert not queue.run_one(main.check_mail_row, main.mark_mail_sent)
    assert len(sent) == 1
    assert sent[0]['From'] == 'alias@example.com'
    assert sent[0]['To'] == 'recipient@example.com'
    assert sent[0]['Cc'] == 'copy@example.com'
    assert sent[0]['Bcc'] == 'hidden@example.com'
    assert sent[0]['Subject'] == 'Test subject'
    assert 'A test message' in sent[0].get_content()
    assert client.get('/api/mail/queue').json()[0]['status'] == 'sent'
    rows = main.get(d['id'])['rows']
    assert rows[0]['tracking']['contacted']
    assert not rows[1]['tracking']['contacted']


def test_expired_credential_blocks_and_cancel_prevents_send(local_mail, tmp_path, monkeypatch):
    client, _, sent = local_mail
    connect(client)
    due = datetime.now(timezone.utc) + timedelta(days=2)
    _, request = schedule_fixture(client, due.isoformat(), 'batch-example-0002')
    assert client.post('/api/mail/schedule', json=request).status_code == 200
    monkeypatch.setattr(mail_scheduler.time, 'time', lambda: due.timestamp() + 1)
    queue = mail_scheduler.MailQueue(tmp_path)
    assert queue.run_one(main.check_mail_row, main.mark_mail_sent)
    assert client.get('/api/mail/credentials').json() == []
    with sqlite3.connect(tmp_path / 'mail-credentials.sqlite3') as db:
        assert db.execute('SELECT COUNT(*) FROM credentials').fetchone()[0] == 0
    assert client.get('/api/mail/queue').json()[0]['status'] == 'blocked'
    assert sent == []
    assert client.post('/api/mail/queue/batch-example-0002/cancel', json={}).json()['count'] == 1
    assert not queue.run_one(main.check_mail_row, main.mark_mail_sent)
    assert client.get('/api/mail/queue').json()[0]['status'] == 'cancelled'
    assert sent == []


def test_blocked_batch_can_be_reconnected_and_rescheduled(local_mail, tmp_path, monkeypatch):
    client, _, sent = local_mail
    connect(client)
    due = datetime.now(timezone.utc) + timedelta(days=2)
    _, request = schedule_fixture(client, due.isoformat(), 'batch-example-0003')
    assert client.post('/api/mail/schedule', json=request).status_code == 200
    clock = [due.timestamp() + 1]
    monkeypatch.setattr(mail_scheduler.time, 'time', lambda: clock[0])
    queue = mail_scheduler.MailQueue(tmp_path)
    assert queue.run_one(main.check_mail_row, main.mark_mail_sent)
    assert client.get('/api/mail/queue').json()[0]['status'] == 'blocked'
    connect(client)
    new_due = datetime.fromtimestamp(clock[0] + 60, timezone.utc).isoformat()
    result = client.post('/api/mail/queue/batch-example-0003/reschedule', json={
        'due': new_due, 'confirm': True,
    })
    assert result.json()['count'] == 1
    assert not queue.run_one(main.check_mail_row, main.mark_mail_sent)
    clock[0] += 61
    assert queue.run_one(main.check_mail_row, main.mark_mail_sent)
    assert len(sent) == 1
    assert client.get('/api/mail/queue').json()[0]['status'] == 'sent'


def test_task_definition_runs_windowless_when_signed_in(tmp_path, monkeypatch):
    calls = []
    fake_python = tmp_path / 'pythonw.exe'
    fake_python.touch()
    monkeypatch.setattr(mail_scheduler.sys, 'executable', str(tmp_path / 'python.exe'))

    def run(args, **kwargs):
        calls.append(args)
        if args[0] == 'whoami.exe':
            return SimpleNamespace(returncode=0, stdout=b'"example-user","S-1-5-21-100"\r\n')
        if '/Query' in args:
            return SimpleNamespace(returncode=1, stdout=b'')
        if '/Create' in args:
            xml = ET.parse(args[args.index('/XML') + 1])
            ns = mail_scheduler.TASK_NAMESPACE
            assert xml.findtext('.//task:Command', namespaces=ns) == str(fake_python)
            assert 'backend.mail_worker' in xml.findtext('.//task:Arguments', namespaces=ns)
            assert xml.findtext('.//task:LogonType', namespaces=ns) == 'InteractiveToken'
            assert xml.findtext('.//task:Repetition/task:Interval', namespaces=ns) == 'PT1M'
            assert xml.findtext('.//task:MultipleInstancesPolicy', namespaces=ns) == 'IgnoreNew'
            return SimpleNamespace(returncode=0, stdout=b'')
        pytest.fail('Unexpected scheduler command')

    monkeypatch.setattr(mail_scheduler.subprocess, 'run', run)
    mail_scheduler.ensure_background_task(tmp_path)
    assert any('/Create' in call for call in calls)

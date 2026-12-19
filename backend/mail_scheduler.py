"""Persistent local Gmail scheduling and Windows-protected credentials."""
import csv
import ctypes
import hashlib
import json
import os
import re
import smtplib
import sqlite3
import ssl
import time
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET
from contextlib import closing, contextmanager
from datetime import datetime, timedelta
from email.errors import HeaderParseError
from email.headerregistry import Address
from email.message import EmailMessage
from email.utils import formatdate, make_msgid
from pathlib import Path
from xml.sax.saxutils import escape

from .data_service import gmail, uid

CREDENTIAL_LIFETIME = 24 * 60 * 60


class MailConflictError(ValueError):
    def __init__(self, conflicts):
        self.conflicts = conflicts
        super().__init__(f'Review {len(conflicts)} matching email(s) before scheduling.')


def mail_fingerprint(draft, sender):
    return hashlib.sha256(json.dumps(
        [sender.casefold(), draft['to'], draft['cc'], draft['bcc'],
         draft['subject'], draft['body']], ensure_ascii=False).encode()).hexdigest()


def queue_entry(row):
    entry = {key: row[key] for key in (
        'id', 'batch', 'dataset_name', 'account', 'sender', 'due', 'status', 'detail', 'updated'
    )}
    draft = json.loads(row['draft'])
    entry.update(subject=draft['subject'], to=draft['to'], cc=draft['cc'], bcc=draft['bcc'])
    return entry


def find_mail_conflicts(db, drafts, sender):
    conflicts = []
    seen = {}
    for index, draft in enumerate(drafts):
        fingerprint = mail_fingerprint(draft, sender)
        previous = seen.get(fingerprint)
        rows = db.execute("""SELECT * FROM mail WHERE fingerprint=? AND (
            status IN ('scheduled','sending','blocked','unknown','partial','gmail-pending',
                       'gmail-registering','gmail-retrying','gmail-uncertain')
            OR (status='gmail-scheduled' AND due>?)) ORDER BY due DESC""",
            (fingerprint, time.time())).fetchall()
        if rows or previous is not None:
            conflicts.append({'index': index, 'matches': [queue_entry(row) for row in rows],
                              'duplicateOf': previous})
        seen.setdefault(fingerprint, index)
    return conflicts


# Each resolution is an explicit, status-checked local action. Remote Gmail
# messages can only be cancelled by the user in Gmail before recording that result.
MAIL_RESOLUTIONS = {
    'cancel': {
        'scheduled': ('cancelled', 'Cancelled by the user before local delivery.'),
        'blocked': ('cancelled', 'Cancelled by the user before local delivery.'),
        'gmail-pending': ('gmail-cancelled', 'Cancelled by the user before Gmail registration.'),
        'gmail-retrying': ('gmail-cancelled', 'Cancelled by the user before Gmail registration.'),
    },
    'confirm-gmail-scheduled': {
        'gmail-uncertain': ('gmail-scheduled', 'The user verified the message in Gmail Scheduled.'),
    },
    'confirm-gmail-sent': {
        'gmail-uncertain': ('gmail-sent', 'The user verified the message in Gmail Sent.'),
        'gmail-scheduled': ('gmail-sent', 'The user verified the message in Gmail Sent.'),
    },
    'confirm-gmail-not-registered': {
        'gmail-uncertain': ('gmail-failed', 'The user verified this message is neither scheduled nor sent in Gmail.'),
    },
    'confirm-gmail-cancelled': {
        'gmail-scheduled': ('gmail-cancelled', 'The user confirmed cancellation in Gmail.'),
    },
    'confirm-local-sent': {
        'unknown': ('sent', 'The user verified delivery in Gmail Sent.'),
        'partial': ('sent', 'The user verified that all intended recipients were handled.'),
    },
    'confirm-local-not-sent': {
        'unknown': ('failed', 'The user verified that the message was not sent.'),
    },
}


class DataBlob(ctypes.Structure):
    _fields_ = [('size', ctypes.c_ulong), ('data', ctypes.POINTER(ctypes.c_ubyte))]


def protect_data(data: bytes, decrypt=False) -> bytes:
    """Use DPAPI in the current Windows user's security context."""
    if os.name != 'nt':
        raise ValueError('Encrypted sending credentials require Windows.')
    crypt32 = ctypes.WinDLL('crypt32', use_last_error=True)
    kernel32 = ctypes.WinDLL('kernel32', use_last_error=True)
    blob_pointer = ctypes.POINTER(DataBlob)
    crypt32.CryptProtectData.argtypes = [
        blob_pointer, ctypes.c_wchar_p, blob_pointer, ctypes.c_void_p,
        ctypes.c_void_p, ctypes.c_ulong, blob_pointer,
    ]
    crypt32.CryptUnprotectData.argtypes = [
        blob_pointer, ctypes.c_void_p, blob_pointer, ctypes.c_void_p,
        ctypes.c_void_p, ctypes.c_ulong, blob_pointer,
    ]
    crypt32.CryptProtectData.restype = ctypes.c_int
    crypt32.CryptUnprotectData.restype = ctypes.c_int
    kernel32.LocalFree.argtypes = [ctypes.c_void_p]
    kernel32.LocalFree.restype = ctypes.c_void_p
    buffer = (ctypes.c_ubyte * len(data)).from_buffer_copy(data)
    source = DataBlob(len(data), buffer)
    result = DataBlob()
    operation = crypt32.CryptUnprotectData if decrypt else crypt32.CryptProtectData
    if not operation(ctypes.byref(source), None, None, None, None, 1, ctypes.byref(result)):
        raise ValueError('Windows could not access the encrypted sending credentials.')
    try:
        return ctypes.string_at(result.data, result.size)
    finally:
        ctypes.memset(result.data, 0, result.size)
        kernel32.LocalFree(result.data)


def address(value):
    if not isinstance(value, str):
        raise ValueError('Enter a valid email address.')
    value = value.strip()
    try:
        if any(c in value for c in '\r\n,;<>'):
            raise ValueError()
        parsed = Address(addr_spec=value)
        if not parsed.username or not parsed.domain or parsed.addr_spec != value:
            raise ValueError()
        return value
    except (ValueError, TypeError, IndexError, HeaderParseError):
        raise ValueError('Enter a valid email address.') from None


def account_key(account):
    return hashlib.sha256(account.casefold().encode()).hexdigest()


class CredentialStore:
    def __init__(self, data_dir):
        self.path = Path(data_dir) / 'mail-credentials.sqlite3'

    @contextmanager
    def connect(self):
        with closing(sqlite3.connect(self.path, timeout=30)) as db:
            with db:
                db.execute('PRAGMA secure_delete=ON')
                db.execute("""CREATE TABLE IF NOT EXISTS credentials (
                    account_key TEXT PRIMARY KEY, encrypted BLOB NOT NULL, expires_at REAL NOT NULL
                )""")
                db.execute('DELETE FROM credentials WHERE expires_at<=?', (time.time(),))
                yield db

    def purge(self):
        with self.connect():
            pass

    def get(self, account):
        with self.connect() as db:
            row = db.execute('SELECT encrypted FROM credentials WHERE account_key=?',
                             (account_key(account),)).fetchone()
            if row:
                credential = json.loads(protect_data(row[0], decrypt=True))
                if credential['expiresAt'] > time.time():
                    return credential
        return None

    def status(self):
        with self.connect() as db:
            credentials = [json.loads(protect_data(row[0], decrypt=True))
                           for row in db.execute('SELECT encrypted FROM credentials')]
        return [{'account': c['account'], 'expiresAt': c['expiresAt']}
                for c in credentials if c['expiresAt'] > time.time()]

    def save(self, account, app_password):
        account = address(account)
        if not isinstance(app_password, str):
            raise ValueError('Enter the 16-character Google app password.')
        app_password = re.sub(r'\s', '', app_password)
        if not re.fullmatch(r'[A-Za-z0-9]{16}', app_password):
            raise ValueError('Enter the 16-character Google app password.')
        # Verify authentication before accepting the credential, without sending mail.
        with smtp_connection(account, app_password):
            pass
        expires_at = time.time() + CREDENTIAL_LIFETIME
        encrypted = protect_data(json.dumps({
            'account': account, 'password': app_password, 'expiresAt': expires_at,
        }).encode('utf-8'))
        with self.connect() as db:
            db.execute('INSERT OR REPLACE INTO credentials VALUES (?,?,?)',
                       (account_key(account), encrypted, expires_at))
        return self.status()

    def remove(self, account):
        with self.connect() as db:
            db.execute('DELETE FROM credentials WHERE account_key=?', (account_key(account),))


TASK_NAMESPACE = {'task': 'http://schemas.microsoft.com/windows/2004/02/mit/task'}


def task_definition(pythonw, root, arguments, sid):
    now = datetime.now().replace(second=0, microsecond=0) + timedelta(minutes=1)
    return f"""<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="{TASK_NAMESPACE['task']}">
  <RegistrationInfo><Description>LeadDesk scheduled Gmail delivery and credential expiry.</Description></RegistrationInfo>
  <Triggers>
    <TimeTrigger>
      <Repetition><Interval>PT1M</Interval><StopAtDurationEnd>false</StopAtDurationEnd></Repetition>
      <StartBoundary>{now.isoformat()}</StartBoundary><Enabled>true</Enabled>
    </TimeTrigger>
  </Triggers>
  <Principals><Principal id="CurrentUser">
    <UserId>{escape(sid)}</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel>
  </Principal></Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <StartWhenAvailable>true</StartWhenAvailable>
    <Enabled>true</Enabled>
    <ExecutionTimeLimit>PT1H</ExecutionTimeLimit>
  </Settings>
  <Actions Context="CurrentUser"><Exec>
    <Command>{escape(str(pythonw))}</Command>
    <Arguments>{escape(arguments)}</Arguments>
    <WorkingDirectory>{escape(str(root))}</WorkingDirectory>
  </Exec></Actions>
</Task>"""


def register_windows_task(data_dir):
    """Register an interactive-user, windowless Windows scheduled worker."""
    if os.name != 'nt':
        raise ValueError('Background scheduling requires Windows Task Scheduler.')
    root = Path(__file__).resolve().parent.parent
    data_dir = Path(data_dir).resolve()
    pythonw = Path(sys.executable).with_name('pythonw.exe')
    if not pythonw.exists():
        raise ValueError('The Python windowless launcher is missing. Run setup.bat again.')
    arguments = subprocess.list2cmdline(['-m', 'backend.mail_worker', '--data', str(data_dir)])
    options = dict(capture_output=True, timeout=30, creationflags=subprocess.CREATE_NO_WINDOW)
    try:
        who = subprocess.run(['whoami.exe', '/user', '/fo', 'csv', '/nh'], check=True, **options)
        sid = next(csv.reader(who.stdout.decode('ascii', errors='replace').splitlines()))[1]
        if not re.fullmatch(r'S-[0-9-]+', sid):
            raise ValueError('Could not identify the current Windows user.')
        identifier = hashlib.sha256((str(data_dir).casefold() + sid).encode()).hexdigest()[:16]
        name = 'LeadDesk Mail ' + identifier
        query = subprocess.run(['schtasks.exe', '/Query', '/TN', name, '/XML'], **options)
        if query.returncode == 0:
            try:
                existing = ET.fromstring(query.stdout)
                ns = TASK_NAMESPACE
                command = existing.findtext('.//task:Exec/task:Command', namespaces=ns)
                args = existing.findtext('.//task:Exec/task:Arguments', namespaces=ns)
                directory = existing.findtext('.//task:Exec/task:WorkingDirectory', namespaces=ns)
                enabled = existing.findtext('.//task:Settings/task:Enabled', namespaces=ns)
                interval = existing.findtext('.//task:Repetition/task:Interval', namespaces=ns)
                if (command, args, directory, interval) == (str(pythonw), arguments, str(root), 'PT1M') and enabled != 'false':
                    return
            except ET.ParseError:
                pass
        with tempfile.TemporaryDirectory() as folder:
            xml_path = Path(folder) / 'leaddesk-task.xml'
            xml_path.write_text(task_definition(pythonw, root, arguments, sid), encoding='utf-16')
            result = subprocess.run(
                ['schtasks.exe', '/Create', '/TN', name, '/XML', str(xml_path), '/F'],
                **options,
            )
        if result.returncode:
            raise ValueError('Windows could not register the LeadDesk background task. Check Task Scheduler permissions.')
    except (OSError, subprocess.SubprocessError, StopIteration, IndexError):
        raise ValueError('Windows Task Scheduler is unavailable. No email was scheduled.') from None


@contextmanager
def worker_lock(data_dir, filename):
    import msvcrt
    path = Path(data_dir) / filename
    with path.open('a+b') as handle:
        handle.seek(0, os.SEEK_END)
        if handle.tell() == 0:
            handle.write(b'\0')
            handle.flush()
        handle.seek(0)
        try:
            msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
        except OSError:
            yield False
            return
        try:
            yield True
        finally:
            handle.seek(0)
            msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)


def start_background_worker(data_dir):
    """Keep delivery running after closing the LeadDesk web server."""
    data_dir = Path(data_dir).resolve()
    with worker_lock(data_dir, 'mail-watch.lock') as available:
        if not available:
            return None
    pythonw = Path(sys.executable).with_name('pythonw.exe')
    root = Path(__file__).resolve().parent.parent
    try:
        process = subprocess.Popen(
            [str(pythonw), '-m', 'backend.mail_worker', '--data', str(data_dir), '--watch'],
            cwd=root, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            creationflags=subprocess.DETACHED_PROCESS | subprocess.CREATE_NEW_PROCESS_GROUP,
        )
    except OSError:
        raise ValueError('The windowless mail worker could not start. No email was scheduled.') from None
    deadline = time.monotonic() + 8
    while time.monotonic() < deadline:
        with worker_lock(data_dir, 'mail-watch.lock') as available:
            if not available:
                return process
        if process.poll() is not None:
            break
        time.sleep(0.1)
    if process.poll() is None:
        process.terminate()
    raise ValueError('The windowless mail worker could not start. No email was scheduled.')


def ensure_background_task(data_dir):
    if os.name != 'nt':
        raise ValueError('Background scheduling requires Windows.')
    try:
        register_windows_task(data_dir)
        return 'task-scheduler'
    except ValueError:
        start_background_worker(data_dir)
        return 'background-worker'


@contextmanager
def smtp_connection(account, password):
    smtp = None
    try:
        smtp = smtplib.SMTP_SSL('smtp.gmail.com', 465, timeout=20, context=ssl.create_default_context())
        smtp.login(account, password)
    except smtplib.SMTPAuthenticationError:
        if smtp:
            smtp.close()
        raise ValueError('Gmail rejected the account or app password.') from None
    except (OSError, smtplib.SMTPException):
        if smtp:
            smtp.close()
        raise ValueError('Could not connect securely to Gmail. Try again when connected.') from None
    try:
        yield smtp
    finally:
        smtp.close()


def draft_message(link):
    parsed = gmail(link['url'])
    if not parsed['valid']:
        raise ValueError('One or more Gmail links contain incomplete or invalid drafts.')
    result = {'row': link['row'], 'subject': parsed['subject'], 'body': parsed['body']}
    for key, field in [('to', 'recipient'), ('cc', 'cc'), ('bcc', 'bcc')]:
        result[key] = [address(v) for v in parsed[field].split(',')] if parsed[field] else []
    # Header construction also rejects any newlines or invalid header values.
    make_message(result, 'sender@example.com')
    return result


def make_message(draft, sender):
    message = EmailMessage()
    message['From'] = address(sender)
    message['To'] = ', '.join(draft['to'])
    if draft['cc']:
        message['Cc'] = ', '.join(draft['cc'])
    if draft['bcc']:
        message['Bcc'] = ', '.join(draft['bcc'])
    message['Subject'] = draft['subject']
    message.set_content(draft['body'])
    return message


def send_message(draft, sender, credential, message_id):
    message = make_message(draft, sender)
    message['Date'] = formatdate(localtime=False)
    message['Message-ID'] = message_id
    try:
        with smtp_connection(credential['account'], credential['password']) as smtp:
            if credential['expiresAt'] <= time.time():
                return 'blocked', 'The Gmail credential expired before sending.'
            try:
                refused = smtp.send_message(message)
            except (smtplib.SMTPRecipientsRefused, smtplib.SMTPSenderRefused, smtplib.SMTPDataError):
                return 'failed', 'Gmail rejected the message.'
            except (OSError, smtplib.SMTPException):
                return 'unknown', 'The connection ended while sending. Check Gmail Sent before retrying.'
            if refused:
                return 'partial', 'Gmail rejected some recipients. Check Gmail Sent before retrying.'
            return 'sent', ''
    except ValueError as exc:
        return 'blocked', str(exc)


def parse_due(value):
    try:
        moment = datetime.fromisoformat(value)
        if moment.tzinfo is None:
            raise ValueError()
        due = moment.timestamp()
        if due <= time.time():
            raise ValueError()
        return due
    except (ValueError, TypeError, OverflowError, OSError):
        raise ValueError('Choose a future date and time with a time zone.') from None


class MailQueue:
    def __init__(self, data_dir):
        self.path = Path(data_dir) / 'mail-queue.sqlite3'
        self.credentials = CredentialStore(data_dir)

    @contextmanager
    def connect(self):
        with closing(sqlite3.connect(self.path, timeout=30)) as db:
            db.row_factory = sqlite3.Row
            with db:
                db.execute("""CREATE TABLE IF NOT EXISTS mail (
                    id TEXT PRIMARY KEY, batch TEXT NOT NULL,
                    dataset TEXT NOT NULL, dataset_name TEXT NOT NULL, row_id TEXT NOT NULL,
                    account TEXT NOT NULL, sender TEXT NOT NULL, due REAL NOT NULL,
                    draft TEXT NOT NULL, fingerprint TEXT NOT NULL, message_id TEXT NOT NULL,
                    exclude_contacted INTEGER NOT NULL, status TEXT NOT NULL,
                    detail TEXT NOT NULL DEFAULT '', updated REAL NOT NULL)""")
                db.execute('CREATE TABLE IF NOT EXISTS native_contact_sync (mail_id TEXT PRIMARY KEY)')
                yield db

    def schedule(self, dataset, account, sender, due, drafts, request_id, exclude_contacted, native=False):
        account = address(account)
        sender = address(sender)
        if not native and self.credentials.get(account) is None:
            raise ValueError('Connect the Gmail account before scheduling.')
        if native and len(drafts) > 100:
            raise ValueError('Gmail allows up to 100 scheduled emails. Select a smaller batch.')
        if not drafts:
            raise ValueError('No usable Gmail drafts are selected.')
        if not re.fullmatch(r'[A-Za-z0-9-]{16,64}', request_id):
            raise ValueError('Invalid scheduling request.')
        with self.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            previous = db.execute('SELECT * FROM mail WHERE batch=?', (request_id,)).fetchall()
            if previous:
                same_messages = sorted(row['draft'] for row in previous) == sorted(
                    json.dumps(draft, ensure_ascii=False) for draft in drafts)
                same_settings = all(row['dataset'] == dataset['id'] and
                                    row['account'] == account and row['sender'] == sender and
                                    row['due'] == due and row['exclude_contacted'] == int(exclude_contacted)
                                    and row['status'].startswith('gmail-') == native
                                    for row in previous)
                if not same_messages or not same_settings:
                    raise ValueError('This request already scheduled a different batch. Open the queue to review it.')
                return {'batch': request_id, 'count': len(previous)}
            for draft in drafts:
                make_message(draft, sender)
            conflicts = find_mail_conflicts(db, drafts, sender)
            if conflicts:
                raise MailConflictError(conflicts)
            for draft in drafts:
                fingerprint = mail_fingerprint(draft, sender)
                db.execute("""INSERT INTO mail
                    (id,batch,dataset,dataset_name,row_id,account,sender,due,draft,fingerprint,
                     message_id,exclude_contacted,status,updated)
                     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                    (uid(), request_id, dataset['id'], dataset['name'], draft['row'],
                     account, sender, due, json.dumps(draft, ensure_ascii=False), fingerprint,
                     make_msgid(domain=sender.rsplit('@', 1)[1]), int(exclude_contacted),
                     'gmail-pending' if native else 'scheduled', time.time()))
        return {'batch': request_id, 'count': len(drafts)}

    def conflicts(self, drafts, sender):
        sender = address(sender)
        if not isinstance(drafts, list):
            raise ValueError('Choose Gmail drafts to check.')
        with self.connect() as db:
            return find_mail_conflicts(db, drafts, sender)

    def resolve(self, item_id, expected_status, action):
        with self.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            row = db.execute('SELECT * FROM mail WHERE id=?', (item_id,)).fetchone()
            if row is None:
                raise ValueError('This email no longer exists in the queue.')
            if row['status'] != expected_status:
                raise ValueError('This email status changed. Refresh the queue and review it again.')
            resolution = MAIL_RESOLUTIONS.get(action, {}).get(row['status'])
            if resolution is None:
                raise ValueError('This action is unavailable for the current email status.')
            status, detail = resolution
            db.execute('UPDATE mail SET status=?, detail=?, updated=? WHERE id=?',
                       (status, detail, time.time(), item_id))
            return dict(db.execute('SELECT * FROM mail WHERE id=?', (item_id,)).fetchone())

    def has_batch(self, batch):
        with self.connect() as db:
            return db.execute('SELECT 1 FROM mail WHERE batch=? LIMIT 1', (batch,)).fetchone() is not None

    def has_pending(self):
        if not self.path.exists():
            return False
        with self.connect() as db:
            return db.execute("SELECT 1 FROM mail WHERE status IN ('scheduled', 'sending') LIMIT 1").fetchone() is not None

    def list(self):
        with self.connect() as db:
            rows = db.execute('SELECT * FROM mail ORDER BY due DESC, id').fetchall()
        return [queue_entry(row) for row in rows]

    def cancel(self, batch):
        with self.connect() as db:
            count = db.execute("""UPDATE mail SET status='cancelled', updated=?
                WHERE batch=? AND status IN ('scheduled','blocked')""",
                (time.time(), batch)).rowcount
            count += db.execute("""UPDATE mail SET status='gmail-cancelled', updated=?
                WHERE batch=? AND status IN ('gmail-pending','gmail-retrying')""",
                (time.time(), batch)).rowcount
        return {'count': count}

    def native_pending(self, batch):
        with self.connect() as db:
            return [dict(row) for row in db.execute(
                "SELECT * FROM mail WHERE batch=? AND status='gmail-pending' ORDER BY rowid", (batch,))]

    def native_claim(self, item_id):
        with self.connect() as db:
            return db.execute("""UPDATE mail SET status='gmail-registering', updated=?
                WHERE id=? AND status IN ('gmail-pending','gmail-retrying')""", (time.time(), item_id)).rowcount == 1

    def native_retry_wait(self, item_id, detail):
        with self.connect() as db:
            return db.execute("""UPDATE mail SET status='gmail-retrying', detail=?, updated=?
                WHERE id=? AND status='gmail-registering'""",
                (detail, time.time(), item_id)).rowcount == 1

    def native_retry_failed(self, batch, due):
        """Requeue only definitively unregistered messages from an approved batch."""
        with self.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            if db.execute("SELECT 1 FROM mail WHERE batch=? AND status IN ('gmail-pending','gmail-registering','gmail-retrying')",
                          (batch,)).fetchone():
                raise ValueError('This Gmail batch is still active. Wait for registration to finish.')
            rows = db.execute("SELECT * FROM mail WHERE batch=? AND status='gmail-failed' ORDER BY rowid",
                              (batch,)).fetchall()
            if not rows:
                raise ValueError('There are no stopped Gmail registrations to retry.')
            account, sender = rows[0]['account'], rows[0]['sender']
            if any(row['account'] != account or row['sender'] != sender for row in rows):
                raise ValueError('The failed registrations use different sending identities.')
            count = 0
            for row in rows:
                duplicate = db.execute("""SELECT 1 FROM mail WHERE fingerprint=? AND id<>?
                    AND status IN ('scheduled','sending','blocked','sent','unknown','partial',
                    'gmail-pending','gmail-registering','gmail-retrying','gmail-uncertain','gmail-scheduled','gmail-sent')""",
                    (row['fingerprint'], row['id'])).fetchone()
                if duplicate:
                    db.execute("UPDATE mail SET status='gmail-skipped', detail=?, updated=? WHERE id=?",
                               ('A matching email already has a pending, confirmed, or uncertain registration or delivery.',
                                time.time(), row['id']))
                    continue
                count += db.execute("""UPDATE mail SET status='gmail-pending', due=?, detail='', updated=?
                    WHERE id=? AND status='gmail-failed'""",
                    (due, time.time(), row['id'])).rowcount
            return {'batch': batch, 'count': count, 'account': account, 'sender': sender}

    def native_finish(self, item_id, status, detail=''):
        with self.connect() as db:
            db.execute("""UPDATE mail SET status=?, detail=?, updated=?
                WHERE id=? AND status='gmail-registering'""", (status, detail, time.time(), item_id))

    def unsynced_native_contacts(self):
        with self.connect() as db:
            return [dict(row) for row in db.execute("""SELECT mail.* FROM mail
                LEFT JOIN native_contact_sync ON native_contact_sync.mail_id=mail.id
                WHERE mail.status IN ('gmail-scheduled','gmail-sent') AND native_contact_sync.mail_id IS NULL
                ORDER BY mail.updated""")]

    def mark_native_contact_synced(self, item_id):
        with self.connect() as db:
            db.execute("""INSERT OR IGNORE INTO native_contact_sync(mail_id)
                SELECT id FROM mail WHERE id=? AND status IN ('gmail-scheduled','gmail-sent')""", (item_id,))

    def native_stop(self, batch, detail):
        with self.connect() as db:
            db.execute("""UPDATE mail SET status='gmail-failed', detail=?, updated=?
                WHERE batch=? AND status IN ('gmail-pending','gmail-retrying')""", (detail, time.time(), batch))

    def recover_native(self):
        if not self.path.exists():
            return
        with self.connect() as db:
            db.execute("""UPDATE mail SET status='gmail-uncertain', detail=?, updated=?
                WHERE status='gmail-registering'""",
                ('Registration was interrupted. Check Gmail Scheduled before retrying.', time.time()))
            db.execute("""UPDATE mail SET status='gmail-failed', detail=?, updated=?
                WHERE status IN ('gmail-pending','gmail-retrying')""",
                ('Registration stopped before this message was submitted.', time.time()))

    def reschedule(self, batch, due):
        with self.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            rows = db.execute("SELECT DISTINCT account FROM mail WHERE batch=? AND status='blocked'", (batch,)).fetchall()
            if not rows or any(not self.credentials.get(row['account']) for row in rows):
                raise ValueError('Connect the Gmail account for the blocked messages first.')
            count = db.execute("""UPDATE mail SET status='scheduled', due=?, detail='', updated=?
                WHERE batch=? AND status='blocked'""", (due, time.time(), batch)).rowcount
        return {'count': count}

    def claim(self):
        with self.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            row = db.execute("""SELECT * FROM mail WHERE status='scheduled' AND due<=?
                ORDER BY due, id LIMIT 1""", (time.time(),)).fetchone()
            if row is None:
                return None
            db.execute("UPDATE mail SET status='sending', updated=? WHERE id=?", (time.time(), row['id']))
            return dict(row)

    def contacted_in_batch(self, item):
        with self.connect() as db:
            return db.execute("SELECT 1 FROM mail WHERE batch=? AND row_id=? AND status IN ('sent','gmail-scheduled','gmail-sent')",
                              (item['batch'], item['row_id'])).fetchone() is not None

    def finish(self, item, status, detail=''):
        with self.connect() as db:
            db.execute("UPDATE mail SET status=?, detail=?, updated=? WHERE id=? AND status='sending'",
                       (status, detail, time.time(), item['id']))

    def recover_interrupted(self):
        # A sender that stopped mid-request might have successfully submitted mail.
        # Keep these messages out of automatic retries.
        with self.connect() as db:
            db.execute("""UPDATE mail SET status='unknown', detail=?, updated=?
                WHERE status='sending' AND updated<?""",
                ('Sending was interrupted. Check Gmail Sent before retrying.',
                 time.time(), time.time() - 120))

    def run_one(self, check_row, mark_sent):
        self.credentials.purge()
        self.recover_interrupted()
        item = self.claim()
        if item is None:
            return False
        try:
            credential = self.credentials.get(item['account'])
            reason = check_row(item)
            message = json.loads(item['draft'])
        except Exception:
            self.finish(item, 'blocked', 'Local data or credentials could not be read. Review and reschedule.')
            return True
        if reason:
            self.finish(item, 'skipped', reason)
            return True
        if credential is None:
            self.finish(item, 'blocked', 'The Gmail account must be reconnected. Reschedule after reconnecting.')
            return True
        try:
            status, detail = send_message(message, item['sender'], credential, item['message_id'])
        except Exception:
            status, detail = 'unknown', 'Sending was interrupted. Check Gmail Sent before retrying.'
        self.finish(item, status, detail)
        if status == 'sent':
            try:
                mark_sent(item)
            except Exception:
                with self.connect() as db:
                    db.execute('UPDATE mail SET detail=? WHERE id=?',
                               ('Sent. The original row tracking could not be updated.', item['id']))
        return True

"""Local, isolated Chrome sessions for Gmail's native Schedule send interface."""
import json
import os
import queue as queue_module
import shutil
import subprocess
import threading
import time
from pathlib import Path

from .mail_scheduler import MailQueue, CREDENTIAL_LIFETIME
from .data_service import uid

NATIVE_LOCK = threading.Lock()
SESSION_LOCK = threading.RLock()
LOGIN_PROCESS = None
ROOT = Path(__file__).resolve().parent.parent
RETRY_DELAY_SECONDS = 5
MAX_REGISTRATION_ATTEMPTS = 3


class GmailSession:
    def __init__(self, data_dir):
        self.root = Path(data_dir).resolve() / 'gmail-native'
        if self.root.resolve() != self.root:
            raise ValueError('The isolated Gmail session directory must be inside local application data.')
        self.metadata = self.root / 'session.json'

    def read(self):
        if not self.metadata.exists():
            return None
        session = json.loads(self.metadata.read_text(encoding='utf-8'))
        name = session.get('profile', '')
        if not isinstance(name, str) or not name.startswith('profile-') or len(name) != 40 or not name[8:].isalnum():
            raise ValueError('Invalid native Gmail browser session.')
        return session

    def profile(self, session):
        path = self.root.resolve() / session['profile']
        if path.resolve() != path:
            raise ValueError('The isolated Gmail browser profile path is invalid.')
        return path

    def status(self):
        with SESSION_LOCK:
            session = self.read()
            active = bool(session and session['expiresAt'] > time.time() and self.profile(session).is_dir())
            return {
                'active': active, 'expiresAt': session['expiresAt'] if active else None,
                'busy': NATIVE_LOCK.locked(),
                'loginOpen': bool(LOGIN_PROCESS and LOGIN_PROCESS.poll() is None),
            }

    def require(self):
        with SESSION_LOCK:
            session = self.read()
            if not session or session['expiresAt'] <= time.time() or not self.profile(session).is_dir():
                raise ValueError('Open the isolated Gmail sign-in window first.')
            if LOGIN_PROCESS and LOGIN_PROCESS.poll() is None:
                raise ValueError('Close the isolated Gmail sign-in window after signing in, then try again.')
            return self.profile(session)

    def open_login(self):
        global LOGIN_PROCESS
        with SESSION_LOCK:
            if NATIVE_LOCK.locked():
                raise ValueError('A Gmail scheduling batch is running. Wait for it to finish.')
            chrome = chrome_executable()
            self.root.mkdir(parents=True, exist_ok=True)
            session = self.read()
            if session and session['expiresAt'] <= time.time():
                if LOGIN_PROCESS and LOGIN_PROCESS.poll() is None:
                    raise ValueError('Close the expired Gmail sign-in window before opening a new session.')
                # Only remove the isolated, generated session directory, never a normal Chrome profile.
                profile = self.profile(session)
                if profile.is_dir():
                    try:
                        shutil.rmtree(profile)
                    except OSError:
                        raise ValueError('Close the expired Gmail browser window and retry.') from None
                session = None
            if not session:
                session = {'profile': 'profile-' + uid(), 'expiresAt': time.time() + CREDENTIAL_LIFETIME}
                profile = self.profile(session)
                profile.mkdir()
                self.metadata.write_text(json.dumps(session), encoding='utf-8')
            profile = self.profile(session)
            profile.mkdir(exist_ok=True)
            try:
                LOGIN_PROCESS = subprocess.Popen([
                    str(chrome), '--user-data-dir=' + str(profile), '--no-first-run',
                    '--no-default-browser-check', '--lang=en-US',
                    'https://mail.google.com/mail/?hl=en#inbox',
                ], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            except OSError:
                raise ValueError('Could not open the isolated Google Chrome window.') from None
        return self.status()


def chrome_executable():
    candidates = []
    if os.name == 'nt':
        import winreg
        for hive in (winreg.HKEY_CURRENT_USER, winreg.HKEY_LOCAL_MACHINE):
            try:
                with winreg.OpenKey(hive, r'Software\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe') as key:
                    candidates.append(Path(winreg.QueryValueEx(key, '')[0]))
            except OSError:
                pass
        for key in ('PROGRAMFILES', 'PROGRAMFILES(X86)', 'LOCALAPPDATA'):
            if os.environ.get(key):
                candidates.append(Path(os.environ[key]) / 'Google' / 'Chrome' / 'Application' / 'chrome.exe')
    found = shutil.which('google-chrome') or shutil.which('chrome')
    if found:
        candidates.append(Path(found))
    for candidate in candidates:
        if candidate.is_file():
            return candidate
    raise ValueError('Install Google Chrome to use Gmail native scheduling.')


def send_command(process, command):
    result = queue_module.Queue(maxsize=1)

    def read_response():
        try:
            result.put(process.stdout.readline())
        except OSError:
            result.put('')

    try:
        process.stdin.write(json.dumps(command, ensure_ascii=False) + '\n')
        process.stdin.flush()
        threading.Thread(target=read_response, daemon=True).start()
        line = result.get(timeout=180)
        if not line:
            raise ValueError()
        response = json.loads(line)
        if not isinstance(response, dict):
            raise ValueError()
        return response
    except (OSError, ValueError, queue_module.Empty):
        raise ValueError('The Gmail browser process stopped. Check Gmail Scheduled before retrying.') from None


def close_browser(process):
    if process is None:
        return
    try:
        process.stdin.close()
    except OSError:
        pass
    try:
        process.wait(timeout=15)
    except subprocess.TimeoutExpired:
        process.terminate()
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait(timeout=5)


def start_browser(profile, account, sender, due, timezone):
    node = shutil.which('node')
    if node is None:
        raise ValueError('Install Node.js and run setup.bat before using native scheduling.')
    flags = subprocess.CREATE_NO_WINDOW if os.name == 'nt' else 0
    detail = 'Could not open Gmail. Sign in and close the login window.'
    for attempt in range(MAX_REGISTRATION_ATTEMPTS):
        process = None
        retryable = True
        try:
            process = subprocess.Popen(
                [node, str(ROOT / 'frontend' / 'native-gmail.mjs')],
                cwd=ROOT / 'frontend', stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL, encoding='utf-8', text=True, bufsize=1, creationflags=flags,
            )
            result = send_command(process, {
                'action': 'init', 'profile': str(profile), 'account': account,
                'sender': sender, 'due': due, 'timezone': timezone,
            })
            if result.get('status') == 'ready':
                return process
            detail = result.get('detail') or detail
            retryable = result.get('retryable') is not False
        except (OSError, ValueError) as exc:
            detail = str(exc) if isinstance(exc, ValueError) else 'Could not start the Gmail browser process.'
        close_browser(process)
        if not retryable:
            break
        if attempt + 1 < MAX_REGISTRATION_ATTEMPTS:
            time.sleep(RETRY_DELAY_SECONDS)
    raise ValueError(detail)


def register_batch(data_dir, batch, profile, account, sender, due, timezone, check_row, mark_registered):
    """Submit approved messages, retrying only confirmed pre-submission failures."""
    queue = MailQueue(data_dir)
    process = None
    current_id = None
    try:
        for item in queue.native_pending(batch):
            for attempt in range(1, MAX_REGISTRATION_ATTEMPTS + 1):
                if not queue.native_claim(item['id']):
                    break
                current_id = item['id']
                if item['due'] <= time.time():
                    queue.native_finish(item['id'], 'gmail-failed', 'The selected send time has passed.')
                    queue.native_stop(batch, 'The selected send time has passed.')
                    return
                try:
                    reason = check_row(item)
                except Exception:
                    result = {'status': 'failed', 'detail': 'Could not read the source row.'}
                else:
                    if reason:
                        queue.native_finish(item['id'], 'gmail-skipped', reason)
                        break
                    if process is None:
                        try:
                            process = start_browser(profile, account, sender, due, timezone)
                        except ValueError as exc:
                            queue.native_finish(item['id'], 'gmail-failed', str(exc))
                            queue.native_stop(batch, str(exc))
                            return
                    try:
                        result = send_command(process, {'action': 'schedule', 'draft': json.loads(item['draft'])})
                    except ValueError as exc:
                        queue.native_finish(item['id'], 'gmail-uncertain', str(exc))
                        close_browser(process)
                        process = None
                        time.sleep(RETRY_DELAY_SECONDS)
                        break

                state = result.get('status')
                detail = result.get('detail') or ''
                if state == 'scheduled':
                    queue.native_finish(item['id'], 'gmail-scheduled', detail)
                    try:
                        mark_registered(item)
                        queue.mark_native_contact_synced(item['id'])
                    except Exception:
                        # Gmail registration succeeded. Reconcile the local checkbox on startup.
                        pass
                    break
                if state != 'failed':
                    # The final Gmail action may have succeeded. Other approved
                    # messages can continue without submitting this one again.
                    queue.native_finish(item['id'], 'gmail-uncertain',
                                        detail or 'Check Gmail Scheduled before retrying.')
                    time.sleep(RETRY_DELAY_SECONDS)
                    break
                if result.get('restart'):
                    close_browser(process)
                    process = None
                if result.get('retryable') is False or attempt >= MAX_REGISTRATION_ATTEMPTS:
                    if attempt >= MAX_REGISTRATION_ATTEMPTS:
                        detail = f'Stopped after {attempt} attempts. {detail}'
                    queue.native_finish(item['id'], 'gmail-failed', detail)
                    break
                if not queue.native_retry_wait(
                    item['id'], f'Retrying in {RETRY_DELAY_SECONDS}s (attempt {attempt + 1}/{MAX_REGISTRATION_ATTEMPTS}). {detail}'
                ):
                    break
                time.sleep(RETRY_DELAY_SECONDS)
    except Exception:
        # Preserve the uncertain state if an unexpected interruption occurred
        # after claiming a message; remaining pre-submission rows can be retried.
        if current_id:
            queue.native_finish(current_id, 'gmail-uncertain',
                                'Registration worker interrupted. Check Gmail Scheduled before retrying.')
        queue.native_stop(batch, 'Registration worker interrupted before submitting this email.')
    finally:
        try:
            close_browser(process)
        finally:
            NATIVE_LOCK.release()

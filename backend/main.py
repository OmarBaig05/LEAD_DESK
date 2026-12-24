import json
import sqlite3
import os
import threading
import time
import webbrowser
from pathlib import Path
from copy import deepcopy
from contextlib import asynccontextmanager, contextmanager, closing
from fastapi import FastAPI, UploadFile, File, Form, HTTPException, Request
from fastapi.responses import JSONResponse, Response, FileResponse
from fastapi.staticfiles import StaticFiles
from .data_service import *
from .operations import *
from .mail_scheduler import CredentialStore, MailQueue, draft_message, parse_due, ensure_background_task, address, MailConflictError, queue_entry
from .gmail_native import GmailSession, NATIVE_LOCK, register_batch
ROOT = Path(__file__).resolve().parent.parent
DATA = Path(os.environ.get('LEADDESK_DATA', str(ROOT / 'data')))
DATA.mkdir(parents=True, exist_ok=True)
DB = DATA / 'leaddesk.sqlite3'
LOCK = threading.RLock()
def resume_mail_delivery():
    try:
        queue = MailQueue(DATA)
        if queue.has_pending() or (queue.credentials.path.exists() and queue.credentials.status()):
            ensure_background_task(DATA)
    except (OSError, ValueError, sqlite3.Error):
        # The queue remains persisted. Connecting an account again retries registration.
        pass


@asynccontextmanager
async def lifespan(app):
    try:
        MailQueue(DATA).recover_native()
        reconcile_native_contacts()
    except (OSError, ValueError, sqlite3.Error):
        pass
    threading.Thread(target=resume_mail_delivery, daemon=True).start()
    yield


app = FastAPI(title='LeadDesk', lifespan=lifespan)

@contextmanager
def connect():
    with closing(sqlite3.connect(DB, timeout=30)) as conn:
        with conn:
            conn.execute('CREATE TABLE IF NOT EXISTS datasets (id TEXT PRIMARY KEY, data TEXT NOT NULL)')
            conn.execute('CREATE TABLE IF NOT EXISTS history (id INTEGER PRIMARY KEY, dataset TEXT, previous TEXT)')
            yield conn

def get(id, conn=None):
    if conn is None:
        with connect() as c:
            return get(id, c)
    result = conn.execute('SELECT data FROM datasets WHERE id=?', (id,)).fetchone()
    if not result:
        raise HTTPException(404, 'Dataset not found')
    return restore_gmail_links(json.loads(result[0]))

def save(d, expected=None, history=True):
    with LOCK, connect() as c:
        c.execute('BEGIN IMMEDIATE')
        prev = c.execute('SELECT data FROM datasets WHERE id=?', (d['id'],)).fetchone()
        if prev:
            old = json.loads(prev[0])
            if expected != old['revision']:
                raise HTTPException(409, 'Dataset changed. Refresh and retry.')
            if history:
                c.execute('INSERT INTO history(dataset,previous) VALUES(?,?)', (d['id'], prev[0]))
                c.execute('DELETE FROM history WHERE dataset=? AND id NOT IN (SELECT id FROM history WHERE dataset=? ORDER BY id DESC LIMIT 15)', (d['id'], d['id']))
            d['revision'] = old['revision'] + 1
        c.execute('INSERT OR REPLACE INTO datasets VALUES(?,?)', (d['id'], json.dumps(d, ensure_ascii=False)))
    return d

@app.middleware('http')
async def local_only(request: Request, call_next):
    host = request.headers.get('host', '').split(':')[0]
    if host not in ('localhost', '127.0.0.1'):
        return JSONResponse({'detail': 'Localhost only'}, 403)
    if request.method not in ('GET', 'HEAD', 'OPTIONS'):
        origin = request.headers.get('origin')
        if origin and origin not in ('http://' + request.headers.get('host', ''), 'http://localhost:5173', 'http://127.0.0.1:5173'):
            return JSONResponse({'detail': 'Unauthorized origin'}, 403)
        if request.headers.get('sec-fetch-site') == 'cross-site' or request.headers.get('x-leaddesk') != 'local':
            return JSONResponse({'detail': 'Local application request required'}, 403)
    try:
        return await call_next(request)
    except MailConflictError as e:
        return JSONResponse({'detail': str(e), 'conflicts': e.conflicts}, 409)
    except (ValueError, KeyError, UnicodeError, csv.Error, sqlite3.Error) as e:
        return JSONResponse({'detail': str(e)}, 400)

@app.get('/api/settings')
def local_settings():
    path = DATA / 'local-settings.json'
    if not path.exists():
        return {'gmailAccount': '', 'senderAliases': []}
    settings = json.loads(path.read_text(encoding='utf-8'))
    return {'gmailAccount': settings.get('gmailAccount', ''),
            'senderAliases': settings.get('senderAliases', [])}

@app.get('/api/datasets')
def list_datasets():
    with connect() as c:
        result = []
        for data, in c.execute('SELECT data FROM datasets'):
            d = json.loads(data)
            result.append({**{k: d[k] for k in ['id', 'name', 'filename', 'sheet', 'folder', 'archived', 'columns', 'imported']}, 'count': len(d['rows'])})
        return result

@app.get('/api/datasets/{id}/revision')
def dataset_revision(id: str):
    with connect() as c:
        result = c.execute("SELECT json_extract(data, '$.revision') FROM datasets WHERE id=?", (id,)).fetchone()
    if result is None:
        raise HTTPException(404, 'Dataset not found')
    return {'revision': result[0]}


@app.get('/api/datasets/{id}')
def fetch(id: str):
    return get(id)

@app.put('/api/datasets/{id}')
def update(id: str, d: dict):
    if d['id'] != id:
        raise ValueError('Dataset ID mismatch')
    return save(d, d['revision'])

@app.patch('/api/datasets/{id}/preferences')
def preferences(id: str, q: dict):
    with LOCK:
        d = get(id)
        d['preferences'].update(q)
        return save(d, d['revision'], False)

@app.delete('/api/datasets/{id}')
def delete(id: str):
    with LOCK, connect() as c:
        get(id, c)
        c.execute('DELETE FROM datasets WHERE id=?', (id,))
        c.execute('DELETE FROM history WHERE dataset=?', (id,))
    return {'ok': True}

@app.post('/api/datasets/{id}/duplicate')
def duplicate(id: str):
    d = get(id)
    d['id'] = uid()
    d['name'] += ' copy'
    d['revision'] = 0
    for r in d['rows']:
        r['id'] = uid()
    return save(d)

@app.post('/api/datasets/{id}/undo')
def undo(id: str):
    with LOCK, connect() as c:
        c.execute('BEGIN IMMEDIATE')
        current = get(id, c)
        h = c.execute('SELECT id,previous FROM history WHERE dataset=? ORDER BY id DESC LIMIT 1', (id,)).fetchone()
        if not h:
            raise ValueError('Nothing to undo')
        d = restore_gmail_links(json.loads(h[1]))
        d['revision'] = current['revision'] + 1
        d['preferences'] = current['preferences']
        c.execute('UPDATE datasets SET data=? WHERE id=?', (json.dumps(d, ensure_ascii=False), id))
        c.execute('DELETE FROM history WHERE id=?', (h[0],))
        return d
UPLOADS = {}
PLANS = {}

@app.post('/api/import/preview')
async def upload(file: UploadFile=File(...), encoding: str=Form(''), delimiter: str=Form('')):
    data = await file.read(50000001)
    if len(data) > 50000000:
        raise ValueError('Maximum upload is 50 MB')
    try:
        sheets = read_file(data, file.filename, encoding, delimiter)
    except Exception as e:
        raise HTTPException(400, 'Unable to read spreadsheet: ' + str(e))
    token = uid()
    UPLOADS[token] = (file.filename, sheets)
    if len(UPLOADS) > 8:
        UPLOADS.pop(next(iter(UPLOADS)))
    return {'token': token, 'filename': file.filename, 'sheets': [preview(file.filename, s, r, w) for s, (r, w) in sheets.items()]}

def preview(filename, s, r, w, header=None):
    d = dataset(filename, s, r, header, w)
    return {**{k: d[k] for k in ['sheet', 'header', 'columns', 'warnings', 'notes']}, 'rows': d['rows'][:5], 'count': len(d['rows']), 'maxRow': len(r)}

@app.post('/api/import/header')
def header(q: dict):
    f, s = UPLOADS[q['token']]
    r, w = s[q['sheet']]
    return preview(f, q['sheet'], r, w, q['header'])

@app.post('/api/import/commit')
def commit(q: dict):
    f, s = UPLOADS[q['token']]
    result = []
    for item in q['sheets']:
        r, w = s[item['sheet']]
        d = dataset(f, item['sheet'], r, item['header'], w)
        result.append(save(d))
    UPLOADS.pop(q['token'], None)
    return result

@app.post('/api/merge/preview')
def merge_preview(q: dict):
    p = merge_plan(get(q['target']), get(q['source']), q)
    PLANS[p['id']] = p
    if len(PLANS) > 10:
        PLANS.pop(next(iter(PLANS)))
    return p

@app.post('/api/merge/apply')
def merge_apply(q: dict):
    p = PLANS[q['id']]
    d = get(p['target'])
    if p['revision'] != d['revision']:
        raise HTTPException(409, 'Target changed; preview again')
    apply_plan(d, p, set(q['approved']))
    d.setdefault('mergeHistory', []).append({'date': now(), 'source': p['sourceName'], 'counts': p['counts'], 'approved': len(set(q['approved']))})
    result = save(d, d['revision'])
    PLANS.pop(q['id'], None)
    return result

@app.post('/api/duplicates')
def duplicates(q: dict):
    return duplicate_groups([get(i) for i in q['keys']], q['keys'], q)

def link_plan(q):
    d = get(q['dataset'])
    ids = set(q['rows'])
    seen = set()
    found = []
    counts = dict(selected=len(ids), valid=0, missing=0, invalid=0, duplicates=0, contacted=0)
    for r in d['rows']:
        if r['id'] not in ids:
            continue
        ls = r['links'].get(q['column'], [])
        if not q.get('allLinks'):
            ls = ls[:1]
        if not ls:
            counts['missing'] += 1
            continue
        for l in ls:
            if q.get('kind', 'all') != 'all' and l['kind'] != q['kind']:
                continue
            if not usable(l):
                counts['invalid'] += 1
                continue
            if (r['tracking']['contacted'] or str(r['tracking'].get('status', '')).casefold() == 'contacted') and l['kind'] == 'gmail':
                counts['contacted'] += 1
                if q.get('excludeContacted', True):
                    continue
            u = destination(l)
            if u in seen:
                counts['duplicates'] += 1
                continue
            seen.add(u)
            found.append(dict(url=u, row=r['id'], kind=l['kind']))
    counts['valid'] = len(found)
    return dict(counts=counts, links=found)

@app.post('/api/links/preview')
def links_preview(q: dict):
    return link_plan(q)
JOBS = {}

def launch_batch(job):
    for _ in range(job['batch']):
        if job['cancelled'] or job['position'] >= len(job['links']):
            break
        l = job['links'][job['position']]
        try:
            ok = webbrowser.open_new_tab(l['url'])
            if ok:
                job['requested'] += 1
                with LOCK:
                    d = get(job['dataset'])
                    r = next((r for r in d['rows'] if r['id'] == l['row']), None)
                    if r:
                        r['tracking']['lastOpened'] = now()
                        if job['mark'] and l['kind'] == 'gmail' and (not r['tracking']['contacted']) and (r['tracking']['status'] == 'Not contacted'):
                            r['tracking']['status'] = 'Draft opened'
                        save(d, d['revision'], False)
            else:
                job['failed'] += 1
        except Exception:
            job['failed'] += 1
        job['position'] += 1
        time.sleep(job['delay'])
    job['running'] = False

def job_status(job):
    return {k: v for k, v in job.items() if k != 'links'}

@app.post('/api/links/open')
def open_links(q: dict):
    if not q.get('confirm'):
        raise ValueError('Confirmation required')
    p = link_plan(q)
    if len(p['links']) > 50 and (not q.get('confirmLarge')):
        raise ValueError('Confirm large operation')
    job = dict(id=uid(), dataset=q['dataset'], links=p['links'], total=len(p['links']), batch=max(1, min(100, int(q.get('batch', 10)))), delay=max(0.1, min(10, float(q.get('delay', 0.4)))), position=0, requested=0, failed=0, cancelled=False, running=True, mark=q.get('mark', False))
    JOBS[job['id']] = job
    threading.Thread(target=launch_batch, args=(job,), daemon=True).start()
    return job_status(job)

@app.get('/api/links/job/{id}')
def job(id: str):
    return job_status(JOBS[id])

@app.post('/api/links/job/{id}/{action}')
def job_action(id: str, action: str):
    j = JOBS[id]
    if action == 'cancel':
        j['cancelled'] = True
    elif action == 'next' and (not j['running']) and (not j['cancelled']):
        j['running'] = True
        threading.Thread(target=launch_batch, args=(j,), daemon=True).start()
    return job_status(j)

def mail_row(item):
    try:
        dataset = get(item['dataset'])
    except HTTPException as exc:
        if exc.status_code == 404:
            return None, None
        raise
    row = next((r for r in dataset['rows'] if r['id'] == item['row_id']), None)
    return dataset, row


def check_mail_row(item):
    with LOCK:
        dataset, row = mail_row(item)
        if row is None:
            return 'The original dataset or row no longer exists.'
        tracking = row['tracking']
        if item['exclude_contacted'] and (tracking['contacted'] or
                str(tracking.get('status', '')).casefold() == 'contacted'):
            if not MailQueue(DATA).contacted_in_batch(item):
                return 'This row was marked contacted after scheduling.'
    return ''


def mark_mail_sent(item):
    for _ in range(3):
        with LOCK:
            dataset, row = mail_row(item)
            if row is None:
                return
            tracking = row['tracking']
            tracking['contacted'] = True
            tracking['lastContacted'] = now()[:10]
            if tracking.get('status') in ('Not contacted', 'Draft opened'):
                tracking['status'] = 'Contacted'
            try:
                save(dataset, dataset['revision'], False)
                return
            except HTTPException as exc:
                if exc.status_code != 409:
                    raise
    raise ValueError('Could not update tracking after sending.')


def mark_mail_registered(item):
    """Check the row once Gmail confirms registration of its scheduled email."""
    for _ in range(3):
        with LOCK:
            dataset, row = mail_row(item)
            if row is None or row['tracking']['contacted']:
                return False
            row['tracking']['contacted'] = True
            try:
                save(dataset, dataset['revision'], False)
                return True
            except HTTPException as exc:
                if exc.status_code != 409:
                    raise
    raise ValueError('Could not update the Contacted checkbox.')


def reconcile_native_contacts():
    queue = MailQueue(DATA)
    if not queue.path.exists():
        return 0
    changed = 0
    for item in queue.unsynced_native_contacts():
        try:
            changed += int(mark_mail_registered(item))
            queue.mark_native_contact_synced(item['id'])
        except (OSError, ValueError, sqlite3.Error, HTTPException):
            # Keep unrecorded confirmations eligible for reconciliation later.
            continue
    return changed


@app.get('/api/mail/credentials')
def mail_credentials():
    return CredentialStore(DATA).status()


@app.post('/api/mail/credentials')
def connect_mail(q: dict):
    ensure_background_task(DATA)
    return CredentialStore(DATA).save(q['account'], q['appPassword'])


@app.delete('/api/mail/credentials')
def disconnect_mail(q: dict):
    CredentialStore(DATA).remove(q['account'])
    return {'ok': True}


@app.post('/api/mail/preview')
def preview_mail(q: dict):
    plan = link_plan({**q, 'kind': 'gmail'})
    drafts = []
    for link in plan['links']:
        try:
            drafts.append(draft_message(link))
        except ValueError:
            plan['counts']['invalid'] += 1
            plan['counts']['valid'] -= 1
    return {'drafts': drafts, 'counts': plan['counts']}


@app.post('/api/mail/conflicts')
def mail_conflicts(q: dict):
    return {'conflicts': MailQueue(DATA).conflicts(q['drafts'], q['sender'])}


def reviewed_mail_drafts(q):
    reviewed = q.get('drafts')
    if not isinstance(reviewed, list) or not reviewed:
        raise ValueError('Choose at least one reviewed Gmail draft.')
    # The user may remove individual drafts. Only an ordered subset of the
    # current verified source selection can be scheduled.
    remaining = iter(preview_mail(q)['drafts'])
    for draft in reviewed:
        if not any(current == draft for current in remaining):
            raise ValueError('The selected Gmail drafts changed. Preview the messages again.')
    return reviewed


@app.post('/api/mail/schedule')
def schedule_mail(q: dict):
    if q.get('confirm') is not True:
        raise ValueError('Confirm the scheduled messages before sending.')
    due = parse_due(q['due'])
    delivery_mode = ensure_background_task(DATA)
    with LOCK:
        dataset = get(q['dataset'])
        plan = preview_mail(q)
        if plan['drafts'] != q.get('drafts'):
            raise ValueError('The selected Gmail drafts changed. Preview the messages again.')
        result = MailQueue(DATA).schedule(
            dataset, q['account'], q['sender'], due, plan['drafts'],
            q['requestId'], bool(q.get('excludeContacted', True)),
        )
        return {**result, 'deliveryMode': delivery_mode}


@app.get('/api/mail/native/session')
def native_session():
    return GmailSession(DATA).status()


@app.post('/api/mail/native/session')
def native_login():
    return GmailSession(DATA).open_login()


@app.post('/api/mail/native/schedule')
def native_schedule(q: dict):
    if q.get('confirm') is not True:
        raise ValueError('Confirm the reviewed Gmail messages before scheduling.')
    due = parse_due(q['due'])
    account = address(q['account'])
    sender = address(q['sender'])
    timezone = q.get('timezone')
    if not isinstance(timezone, str) or not timezone or len(timezone) > 100:
        raise ValueError('Choose a valid local time zone.')
    # Reserve the dedicated browser for one registration batch at a time.
    if not NATIVE_LOCK.acquire(blocking=False):
        raise ValueError('Another Gmail batch is being registered. Wait for it to finish.')
    try:
        profile = GmailSession(DATA).require()
        with LOCK:
            dataset = get(q['dataset'])
            queue = MailQueue(DATA)
            if queue.has_batch(q['requestId']):
                # A prior successful registration can change the row's Contacted
                # checkbox. Validate duplicate requests against the approved snapshot.
                reviewed = q.get('drafts')
            else:
                reviewed = reviewed_mail_drafts(q)
            result = queue.schedule(
                dataset, account, sender, due, reviewed, q['requestId'],
                bool(q.get('excludeContacted', True)), native=True,
            )
        if not MailQueue(DATA).native_pending(result['batch']):
            NATIVE_LOCK.release()
            return result
        thread = threading.Thread(
            target=register_batch, args=(DATA, result['batch'], profile, account, sender, q['due'], timezone, check_mail_row, mark_mail_registered),
            daemon=True,
        )
        try:
            thread.start()
        except RuntimeError:
            MailQueue(DATA).native_stop(result['batch'], 'Could not start the Gmail registration worker. Retry again.')
            raise ValueError('Could not start the Gmail registration worker. Retry again.') from None
        return result
    except Exception:
        NATIVE_LOCK.release()
        raise


@app.post('/api/mail/native/queue/{batch}/retry')
def native_retry(batch: str, q: dict):
    if q.get('confirm') is not True:
        raise ValueError('Confirm retrying the stopped registrations at the selected time.')
    due = parse_due(q['due'])
    timezone = q.get('timezone')
    if not isinstance(timezone, str) or not timezone or len(timezone) > 100:
        raise ValueError('Choose a valid local time zone.')
    if not NATIVE_LOCK.acquire(blocking=False):
        raise ValueError('Another Gmail batch is being registered. Wait for it to finish.')
    try:
        profile = GmailSession(DATA).require()
        result = MailQueue(DATA).native_retry_failed(batch, due)
        if not result['count']:
            NATIVE_LOCK.release()
            return result
        thread = threading.Thread(
            target=register_batch,
            args=(DATA, batch, profile, result['account'], result['sender'], q['due'], timezone, check_mail_row, mark_mail_registered),
            daemon=True,
        )
        try:
            thread.start()
        except RuntimeError:
            MailQueue(DATA).native_stop(batch, 'Could not start the Gmail registration worker. Retry again.')
            raise ValueError('Could not start the Gmail registration worker. Retry again.') from None
        return result
    except Exception:
        NATIVE_LOCK.release()
        raise


@app.get('/api/mail/queue')
def list_mail():
    return MailQueue(DATA).list()


@app.post('/api/mail/queue/items/{item_id}/resolve')
def resolve_mail_item(item_id: str, q: dict):
    if q.get('confirm') is not True:
        raise ValueError('Confirm the queue action before applying it.')
    queue = MailQueue(DATA)
    item = queue.resolve(item_id, q['expectedStatus'], q['action'])
    if item['status'] in ('gmail-scheduled', 'gmail-sent'):
        try:
            mark_mail_registered(item)
            queue.mark_native_contact_synced(item['id'])
        except (ValueError, OSError, sqlite3.Error, HTTPException):
            # Confirmation is durable; the checkbox is reconciled later if needed.
            pass
    elif item['status'] == 'sent':
        mark_mail_sent(item)
    return queue_entry(item)


@app.post('/api/mail/queue/{batch}/cancel')
def cancel_mail(batch: str):
    return MailQueue(DATA).cancel(batch)


@app.post('/api/mail/queue/{batch}/reschedule')
def reschedule_mail(batch: str, q: dict):
    if q.get('confirm') is not True:
        raise ValueError('Confirm the new scheduled time.')
    due = parse_due(q['due'])
    ensure_background_task(DATA)
    return MailQueue(DATA).reschedule(batch, due)


@app.post('/api/gmail/parse')
def parse(q: dict):
    return gmail(q['url'], q.get('account'), q.get('expected'))

@app.post('/api/gmail/generate')
def drafts(q: dict):
    d = get(q['dataset'])
    account = q.get('account', d['preferences'].get('account'))
    if account is None:
        account = local_settings()['gmailAccount']
    results = []
    for r in d['rows']:
        if r['id'] not in q['rows']:
            continue
        try:
            u = generate(*(str(r['cells'].get(q[k]) or '') for k in ['recipient', 'subject', 'body']), account)
            results.append(dict(row=r['id'], url=u))
        except ValueError as e:
            results.append(dict(row=r['id'], error=str(e)))
    return results

@app.post('/api/export')
def export(q: dict):
    d = get(q['dataset'])
    fmt = q.get('format', 'csv')
    b = export_data(d, set(q['rows']), set(q['columns']), q.get('tracking', False), fmt, q.get('bom', True), q.get('safe', True), q.get('labels', False))
    return Response(b, media_type='text/csv' if fmt == 'csv' else 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', headers={'Content-Disposition': f'attachment; filename="leaddesk.{fmt}"'})

@app.get('/api/backup')
def backup():
    with LOCK, connect() as c:
        tmp = DATA / 'backup.sqlite3'
        with closing(sqlite3.connect(tmp)) as dest:
            c.backup(dest)
    return FileResponse(tmp, filename='leaddesk-backup.sqlite3')

@app.post('/api/restore')
async def restore(file: UploadFile=File(...)):
    if any((j['running'] for j in JOBS.values())):
        raise ValueError('Wait for the active link-opening batch before restoring')
    data = await file.read(200000001)
    if len(data) > 200000000:
        raise ValueError('Backup too large')
    temp = DATA / 'restore-check.sqlite3'
    temp.write_bytes(data)
    try:
        with closing(sqlite3.connect(temp)) as test:
            test.execute('PRAGMA trusted_schema=OFF')
            schema = test.execute("SELECT type,name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'").fetchall()
            if sorted(schema) != [('table', 'datasets'), ('table', 'history')]:
                raise ValueError('Invalid LeadDesk backup schema')
            if test.execute('PRAGMA integrity_check').fetchone()[0] != 'ok':
                raise ValueError('Corrupt backup')
            for raw, in test.execute('SELECT data FROM datasets'):
                d = json.loads(raw)
                if not all((k in d for k in ('id', 'rows', 'columns', 'revision'))):
                    raise ValueError('Invalid backup')
            with LOCK, connect() as dest:
                test.backup(dest)
            PLANS.clear()
            UPLOADS.clear()
            for job in JOBS.values(): job['cancelled'] = True
    finally:
        temp.unlink(missing_ok=True)
    return {'ok': True}
DIST = ROOT / 'frontend' / 'dist'
if DIST.exists():
    app.mount('/', StaticFiles(directory=DIST, html=True), name='frontend')

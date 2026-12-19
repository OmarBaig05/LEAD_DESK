import { useEffect, useState } from 'react';
import { api, Button, Modal, uuid } from './common';

type Credential = { account: string; expiresAt: number };
type Draft = {
    row: string;
    to: string[];
    cc: string[];
    bcc: string[];
    subject: string;
    body: string;
};
type MailPreview = { drafts: Draft[]; counts: Record<string, number> };
type NativeSession = { active: boolean; expiresAt: number | null; busy: boolean; loginOpen: boolean };
type QueueItem = {
    id: string;
    batch: string;
    dataset_name: string;
    account: string;
    sender: string;
    due: number;
    status: string;
    detail: string;
    to: string[];
    cc: string[];
    bcc: string[];
    subject: string;
};

type MailConflict = { index: number; matches: QueueItem[]; duplicateOf: number | null };
type ConflictCheck = { key: string; conflicts: MailConflict[] };
type Resolution = { action: string; label: string; confirmation: string };

function localDateTime(date = new Date(Date.now() + 5 * 60_000)) {
    return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

function dateLabel(seconds: number) {
    return new Date(seconds * 1000).toLocaleString();
}

const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const nativeActive = (status: string) => ['gmail-pending', 'gmail-registering', 'gmail-retrying'].includes(status);

function statusLabel(status: string) {
    return ({
        'gmail-pending': 'Waiting for Gmail',
        'gmail-registering': 'Registering in Gmail',
        'gmail-retrying': 'Waiting to retry',
        'gmail-skipped': 'Registration skipped',
        'gmail-scheduled': 'Scheduled in Gmail',
        'gmail-sent': 'Verified sent in Gmail',
        'gmail-uncertain': 'Check Gmail Scheduled',
        'gmail-failed': 'Registration stopped',
        'gmail-cancelled': 'Registration cancelled',
    } as Record<string, string>)[status] || status;
}

function gmailScheduled(account: string) {
    return 'https://mail.google.com/mail/?authuser=' + encodeURIComponent(account) + '#scheduled';
}

function gmailSent(account: string) {
    return 'https://mail.google.com/mail/?authuser=' + encodeURIComponent(account) + '#sent';
}

function queueResolutions(status: string): Resolution[] {
    const cancel = {
        action: 'cancel', label: 'Cancel queued email',
        confirmation: 'Cancel just this email in LeadDesk?',
    };
    const foundScheduled = {
        action: 'confirm-gmail-scheduled', label: 'Confirm scheduled in Gmail',
        confirmation: 'Have you found this exact recipient, subject and send time in Gmail Scheduled?',
    };
    const foundSent = {
        action: 'confirm-gmail-sent', label: 'Confirm sent in Gmail',
        confirmation: 'Have you found this exact email in Gmail Sent?',
    };
    const notRegistered = {
        action: 'confirm-gmail-not-registered', label: 'Confirm not scheduled or sent',
        confirmation: 'Have you checked both Gmail Scheduled and Sent and verified that this exact email appears in neither folder? It will become eligible for retry.',
    };
    const cancelled = {
        action: 'confirm-gmail-cancelled', label: 'Confirm cancelled in Gmail',
        confirmation: 'Have you already cancelled this exact email in Gmail Scheduled? This records the cancellation in LeadDesk and allows a new schedule.',
    };
    const sent = {
        action: 'confirm-local-sent', label: 'Confirm delivery',
        confirmation: 'Have you verified that this exact message has been handled for all intended recipients?',
    };
    const notSent = {
        action: 'confirm-local-not-sent', label: 'Confirm not sent',
        confirmation: 'Have you verified that this email was never sent? It will become eligible for another attempt.',
    };
    switch (status) {
        case 'scheduled':
        case 'blocked':
        case 'gmail-pending':
        case 'gmail-retrying':
            return [cancel];
        case 'gmail-uncertain':
            return [foundScheduled, foundSent, notRegistered];
        case 'gmail-scheduled':
            return [foundSent, cancelled];
        case 'unknown':
            return [sent, notSent];
        case 'partial':
            return [sent];
        default:
            return [];
    }
}

function QueueItemActions({ item, onChange, onError }: {
    item: QueueItem;
    onChange: (item: QueueItem) => void;
    onError: (error: string) => void;
}) {
    const [busy, setBusy] = useState(false);
    const resolutions = queueResolutions(item.status);
    async function resolve(choice: Resolution) {
        if (!confirm(choice.confirmation + '\n\n' + item.to.join(', ') + '\n' + item.subject)) return;
        setBusy(true);
        onError('');
        try {
            const result: QueueItem = await api('/mail/queue/items/' + item.id + '/resolve', 'POST', {
                action: choice.action, expectedStatus: item.status, confirm: true,
            });
            onChange(result);
        } catch (err) {
            onError((err as Error).message);
        } finally {
            setBusy(false);
        }
    }

    if (!resolutions.length && !['sending', 'gmail-registering'].includes(item.status)) return null;
    return <div className="actions mail-item-actions">
        {['gmail-uncertain', 'gmail-scheduled'].includes(item.status) &&
            <a className="button" href={gmailScheduled(item.account)} target="_blank" rel="noreferrer">Check Gmail Scheduled</a>}
        {['gmail-uncertain', 'gmail-scheduled', 'unknown', 'partial'].includes(item.status) &&
            <a className="button" href={gmailSent(item.account)} target="_blank" rel="noreferrer">Check Gmail Sent</a>}
        {resolutions.map(choice => <Button key={choice.action} disabled={busy} onClick={() => resolve(choice)}>{choice.label}</Button>)}
        {['sending', 'gmail-registering'].includes(item.status) &&
            <span className="muted">Wait for this active operation to finish.</span>}
    </div>;
}

function RetryNativeBatch({ batch, messages, blocked = false, onRetry, onError }: {
    batch: string;
    messages: QueueItem[];
    blocked?: boolean;
    onRetry: () => void;
    onError: (error: string) => void;
}) {
    const failed = messages.filter(item => item.status === 'gmail-failed');
    const initial = (failed[0]?.due ?? 0) * 1000;
    const [date, setDate] = useState(() => initial > Date.now() ? localDateTime(new Date(initial)) : localDateTime());
    const [busy, setBusy] = useState(false);
    if (!failed.length) return null;
    const validDate = new Date(date).getTime() > Date.now();

    async function retry() {
        if (!confirm('Retry ' + failed.length + ' stopped Gmail registrations for ' + new Date(date).toLocaleString() + '?')) return;
        setBusy(true);
        onError('');
        try {
            const result = await api('/mail/native/queue/' + batch + '/retry', 'POST', {
                due: new Date(date).toISOString(), timezone, confirm: true,
            });
            if (!result.count) onError('No stopped registrations are eligible to retry. Review the Gmail statuses.');
            onRetry();
        } catch (err) {
            onError((err as Error).message);
        } finally {
            setBusy(false);
        }
    }

    return <div className="mail-connection">
        <p>Retry {failed.length} stopped registration{failed.length === 1 ? '' : 's'}. Already confirmed or uncertain messages remain excluded.</p>
        <label className="field">Retry send date and time ({timezone})
            <input type="datetime-local" value={date} min={localDateTime(new Date())} onChange={e => setDate(e.target.value)}/>
        </label>
        <div className="actions">
            <Button primary disabled={blocked || busy || !validDate} onClick={retry}>{busy ? 'Starting retry...' : 'Retry stopped registrations'}</Button>
            <Button disabled={blocked || busy} onClick={async () => {
                try {
                    await api('/mail/native/session', 'POST', {});
                    onError('Sign into Gmail and close the isolated Chrome window before retrying.');
                } catch (err) { onError((err as Error).message); }
            }}>Open Gmail sign-in window</Button>
        </div>
    </div>;
}

function useCredentials() {
    const [credentials, setCredentials] = useState<Credential[]>([]);
    const [error, setError] = useState('');
    const refresh = () => api('/mail/credentials').then(setCredentials).catch((err: Error) => setError(err.message));
    useEffect(() => {
        refresh();
        const timer = window.setInterval(refresh, 15_000);
        return () => window.clearInterval(timer);
    }, []);
    return { credentials, setCredentials, error, setError };
}

function AccountConnection({ account, setAccount, credentials, onChange, onError }: {
    account: string;
    setAccount: (account: string) => void;
    credentials: Credential[];
    onChange: (credentials: Credential[]) => void;
    onError: (error: string) => void;
}) {
    const [password, setPassword] = useState('');
    const [busy, setBusy] = useState(false);
    const connection = credentials.find(c => c.account.toLowerCase() === account.trim().toLowerCase());
    const connected = connection && connection.expiresAt * 1000 > Date.now();

    async function connect() {
        setBusy(true);
        onError('');
        try {
            onChange(await api('/mail/credentials', 'POST', { account: account.trim(), appPassword: password }));
        } catch (err) {
            onError((err as Error).message);
        } finally {
            setPassword('');
            setBusy(false);
        }
    }

    return <section className="mail-connection">
        <label className="field">Gmail sign-in address
            <input type="email" autoComplete="off" list="connected-gmail-accounts" value={account} onChange={e => setAccount(e.target.value)} placeholder="you@example.com"/>
        </label>
        <datalist id="connected-gmail-accounts">{credentials.map(c => <option key={c.account} value={c.account}/>)}</datalist>
        {connected && <p className="mail-connected">Connected until {dateLabel(connection.expiresAt)}</p>}
        <label className="field">Google app password
            <input type="password" value={password} onChange={e => setPassword(e.target.value)} autoComplete="new-password" placeholder="16-character app password"/>
        </label>
        <div className="actions">
            <Button disabled={busy || !account.trim() || !password.trim()} onClick={connect}>{busy ? 'Connecting...' : connected ? 'Renew for 24 hours' : 'Connect for 24 hours'}</Button>
            {connected && <Button disabled={busy} onClick={async () => {
                try {
                    await api('/mail/credentials', 'DELETE', { account: account.trim() });
                    onChange(credentials.filter(c => c.account !== connection.account));
                } catch (err) { onError((err as Error).message); }
            }}>Disconnect</Button>}
            <a href="https://myaccount.google.com/apppasswords" target="_blank" rel="noreferrer">Create app password</a>
        </div>
        <p className="muted">Use a Google app password with 2-Step Verification. Credentials are encrypted in local storage and expire after 24 hours.</p>
    </section>;
}

export function ScheduleMailDialog({ payload, defaultAccount, defaultSender, back, close, notify }: {
    payload: Record<string, unknown>;
    defaultAccount: string;
    defaultSender: string;
    back: () => void;
    close: () => void;
    notify: (message: string) => void;
}) {
    const { credentials, setCredentials, error, setError } = useCredentials();
    const [mode, setMode] = useState<'native' | 'local'>('native');
    const [nativeSession, setNativeSession] = useState<NativeSession | null>(null);
    const [nativeBatch, setNativeBatch] = useState('');
    const [nativeItems, setNativeItems] = useState<QueueItem[]>([]);
    const [account, setAccount] = useState(defaultAccount);
    const [sender, setSender] = useState(defaultSender);
    const [due, setDue] = useState(localDateTime);
    const [preview, setPreview] = useState<MailPreview | null>(null);
    const [skipped, setSkipped] = useState<Set<number>>(new Set());
    const [conflictCheck, setConflictCheck] = useState<ConflictCheck | null>(null);
    const [conflictRevision, setConflictRevision] = useState(0);
    const [conflictError, setConflictError] = useState('');
    const [submittedCount, setSubmittedCount] = useState(0);
    const [confirmed, setConfirmed] = useState(false);
    const [busy, setBusy] = useState(false);
    const [requestId] = useState(uuid);
    const payloadKey = JSON.stringify(payload);

    useEffect(() => {
        let current = true;
        setPreview(null);
        setSkipped(new Set());
        setConflictCheck(null);
        setConfirmed(false);
        api('/mail/preview', 'POST', JSON.parse(payloadKey))
            .then(result => { if (current) setPreview(result); })
            .catch((err: Error) => { if (current) setError(err.message); });
        return () => { current = false; };
    }, [payloadKey]);

    useEffect(() => {
        if (mode !== 'native') return;
        const refresh = () => api('/mail/native/session').then(setNativeSession).catch((err: Error) => setError(err.message));
        refresh();
        const timer = window.setInterval(refresh, 2_000);
        return () => window.clearInterval(timer);
    }, [mode]);

    useEffect(() => {
        if (!nativeBatch) return;
        const refresh = () => api('/mail/queue')
            .then((items: QueueItem[]) => setNativeItems(items.filter(item => item.batch === nativeBatch)))
            .catch((err: Error) => setError(err.message));
        refresh();
        const timer = window.setInterval(refresh, 1_000);
        return () => window.clearInterval(timer);
    }, [nativeBatch]);

    const connected = credentials.find(c => c.account.toLowerCase() === account.trim().toLowerCase() && c.expiresAt * 1000 > Date.now());
    const selectedTime = new Date(due).getTime();
    const from = sender.trim() || account.trim();
    const included = (preview?.drafts || []).map((draft, index) => ({ draft, index })).filter(item => !skipped.has(item.index));
    const includedDrafts = included.map(item => item.draft);
    const conflictKey = JSON.stringify({ drafts: includedDrafts, sender: from });
    const checked = conflictCheck?.key === conflictKey;
    const conflicts = checked ? conflictCheck.conflicts : [];

    useEffect(() => {
        if (nativeBatch || !preview || !from || !includedDrafts.length) return;
        let current = true;
        setConflictCheck(null);
        setConflictError('');
        api('/mail/conflicts', 'POST', JSON.parse(conflictKey))
            .then(result => { if (current) setConflictCheck({ key: conflictKey, conflicts: result.conflicts }); })
            .catch((err: Error) => { if (current) setConflictError(err.message); });
        return () => { current = false; };
    }, [conflictKey, conflictRevision, nativeBatch]);

    function removeDraft(index: number) {
        setSkipped(previous => new Set([...previous, index]));
        setConfirmed(false);
        setError('');
    }

    function refreshConflicts() {
        setConflictCheck(null);
        setConflictRevision(previous => previous + 1);
        setConfirmed(false);
    }

    let scheduleBlocker = '';
    if (!Number.isFinite(selectedTime) || selectedTime <= Date.now()) {
        scheduleBlocker = 'Choose a future send date and time. The selected time has already passed or is invalid.';
    } else if (!preview) {
        scheduleBlocker = 'Wait for the selected Gmail drafts to load.';
    } else if (!includedDrafts.length) {
        scheduleBlocker = 'Select at least one valid Gmail draft.';
    } else if (!account.trim() || !from) {
        scheduleBlocker = 'Enter the Gmail account and sender address.';
    } else if (!checked) {
        scheduleBlocker = conflictError || 'Checking the selected emails against the existing queue.';
    } else if (conflicts.length) {
        scheduleBlocker = 'Resolve or remove the matching emails from this batch before scheduling.';
    } else if (mode === 'native') {
        if (includedDrafts.length > 100) {
            scheduleBlocker = 'Select at most 100 Gmail drafts per batch.';
        } else if (!nativeSession?.active) {
            scheduleBlocker = 'Open the Gmail sign-in window to create a browser session.';
        } else if (nativeSession.loginOpen) {
            scheduleBlocker = 'Finish signing in and close the isolated Gmail browser window.';
        } else if (nativeSession.busy) {
            scheduleBlocker = 'Wait for the current Gmail registration batch to finish.';
        }
    } else if (!connected) {
        scheduleBlocker = 'Connect the Gmail account with a valid app password.';
    }
    if (!scheduleBlocker && !confirmed) {
        scheduleBlocker = 'Review the emails and tick the approval checkbox.';
    }
    const canSchedule = !scheduleBlocker;

    async function openNativeLogin() {
        setBusy(true);
        setError('');
        try {
            setNativeSession(await api('/mail/native/session', 'POST', {}));
        } catch (err) {
            setError((err as Error).message);
        } finally {
            setBusy(false);
        }
    }

    async function schedule() {
        setBusy(true);
        setError('');
        try {
            const result = await api(mode === 'native' ? '/mail/native/schedule' : '/mail/schedule', 'POST', {
                ...payload, drafts: includedDrafts, account: account.trim(), sender: from,
                due: new Date(due).toISOString(), timezone, requestId, confirm: true,
            });
            if (mode === 'native') {
                setSubmittedCount(result.count);
                setNativeBatch(result.batch);
            } else {
                const count = result.count + (result.count === 1 ? ' email scheduled' : ' emails scheduled');
                notify(count + (result.deliveryMode === 'background-worker' ? ' ? Background worker active' : ''));
                close();
            }
        } catch (err) {
            const matches = (err as Error & { conflicts?: MailConflict[] }).conflicts;
            if (Array.isArray(matches)) {
                setConflictCheck({ key: conflictKey, conflicts: matches });
                setConfirmed(false);
            }
            setError((err as Error).message);
        } finally {
            setBusy(false);
        }
    }

    if (nativeBatch) {
        const running = !nativeItems.length || nativeItems.some(item => nativeActive(item.status));
        const registered = nativeItems.filter(item => item.status === 'gmail-scheduled').length;
        return <Modal title="Gmail registration progress" close={close} wide>
            <p>{registered} of {submittedCount || nativeItems.length} emails confirmed in Gmail Scheduled.</p>
            <progress value={nativeItems.filter(item => !nativeActive(item.status)).length} max={submittedCount || 1}/>
            {running && <p className="muted">Keep LeadDesk running until registration finishes. Failed registrations retry after 5 seconds, up to three attempts.</p>}
            <div className="preview-scroll tall"><table><thead><tr><th>Recipient</th><th>Subject</th><th>Gmail status</th></tr></thead>
                <tbody>{nativeItems.map(item => <tr key={item.id}><td>{item.to.join(', ')}</td><td title={item.subject}>{item.subject}</td><td title={item.detail}>{statusLabel(item.status)}{item.detail ? ' - ' + item.detail : ''}</td></tr>)}</tbody>
            </table></div>
            {nativeItems.some(item => item.status === 'gmail-uncertain') && <p className="warning">Check Gmail Scheduled for uncertain messages before attempting them again.</p>}
            {!running && <RetryNativeBatch batch={nativeBatch} messages={nativeItems} onError={setError}
                onRetry={() => api('/mail/queue').then((items: QueueItem[]) => setNativeItems(items.filter(item => item.batch === nativeBatch))).catch((err: Error) => setError(err.message))}/>}
            {error && <p className="warning" role="alert">{error}</p>}
            <div className="actions">
                {running && <Button onClick={async () => {
                    try { await api('/mail/queue/' + nativeBatch + '/cancel', 'POST', {}); }
                    catch (err) { setError((err as Error).message); }
                }}>Cancel remaining registrations</Button>}
                <a className="button" href={gmailScheduled(account)} target="_blank" rel="noreferrer">Open Gmail Scheduled</a>
                <Button primary onClick={close}>{running ? 'Close progress' : 'Done'}</Button>
            </div>
        </Modal>;
    }

    return <Modal title="Schedule selected Gmail emails" close={close} wide>
        <div className="mail-layout">
            <div>
                <label className="field">Delivery method
                    <select value={mode} onChange={e => { setMode(e.target.value as 'native' | 'local'); setConfirmed(false); setError(''); }}>
                        <option value="native">Gmail Scheduled folder</option>
                        <option value="local">LeadDesk local scheduler</option>
                    </select>
                </label>
                {mode === 'local' ? <AccountConnection account={account} setAccount={value => { setAccount(value); setConfirmed(false); }} credentials={credentials} onChange={setCredentials} onError={setError}/> :
                    <section className="mail-connection">
                        <label className="field">Gmail sign-in address
                            <input type="email" autoComplete="off" value={account} onChange={e => { setAccount(e.target.value); setConfirmed(false); }} placeholder="you@example.com"/>
                        </label>
                        <Button disabled={busy || nativeSession?.busy} onClick={openNativeLogin}>{nativeSession?.active ? 'Open Gmail sign-in window again' : 'Open Gmail sign-in window'}</Button>
                        <p className="muted">Sign into the isolated Chrome window with this Gmail account, then close that window. LeadDesk will reopen it to register the reviewed emails.</p>
                        {nativeSession?.loginOpen && <p className="warning">Finish signing in and close the Gmail sign-in window.</p>}
                        {nativeSession?.active && !nativeSession.loginOpen && <p className="mail-connected">Browser session available until {dateLabel(nativeSession.expiresAt!)}</p>}
                    </section>}
                <label className="field">Send from address
                    <input type="email" value={sender} placeholder={account || 'Gmail sign-in address'} onChange={e => { setSender(e.target.value); setConfirmed(false); }}/>
                </label>
                <p className="muted">Use your Gmail address or an alias already verified in Gmail's Send mail as settings.</p>
                <label className="field">Send date and time ({timezone})
                    <input type="datetime-local" value={due} min={localDateTime(new Date())} onChange={e => { setDue(e.target.value); setConfirmed(false); }}/>
                </label>
                {mode === 'native' ? <p className="muted">Gmail handles delivery after registration, even when your computer is switched off. Keep LeadDesk and Chrome running until the registration progress finishes.</p> :
                    <p className="muted">The background mail worker delivers while LeadDesk is closed and your computer is running, online, and signed in. Missed sends are processed when the worker becomes available.</p>}
                {mode === 'local' && !!connected && selectedTime >= connected.expiresAt * 1000 &&
                    <p className="warning">This time is after your connection expires. Renew the account before the send time or the batch will be blocked.</p>}
                {mode === 'native' && includedDrafts.length > 100 && <p className="warning">Gmail permits up to 100 scheduled messages at a time. Select a smaller batch.</p>}
            </div>
            <div>
                <h3>Review {includedDrafts.length} emails</h3>
                {!preview && <p>Loading selected drafts...</p>}
                {preview && <div className="counts">{Object.entries(preview.counts).map(([key, value]) => <div key={key}><b>{value}</b><small>{key}</small></div>)}</div>}
                {conflictError && <div className="actions"><Button onClick={refreshConflicts}>Recheck matches</Button></div>}
                {skipped.size > 0 && <div className="actions"><span>{skipped.size} removed from this batch</span>
                    <Button onClick={() => { setSkipped(new Set()); setConfirmed(false); }}>Restore removed emails</Button>
                </div>}
                {conflicts.length > 0 && <section className="mail-conflicts" aria-label="Matching queued emails">
                    <h3>{conflicts.length} matching email{conflicts.length === 1 ? '' : 's'}</h3>
                    <p className="muted">Review the existing registration or remove the matching email from this batch.</p>
                    <div className="actions"><Button onClick={() => {
                        setSkipped(previous => new Set([...previous, ...conflicts.map(conflict => included[conflict.index]?.index).filter(index => index !== undefined)]));
                        setConfirmed(false); setError('');
                    }}>Remove all matches from this batch</Button>
                    <Button onClick={refreshConflicts}>Recheck matches</Button></div>
                    {conflicts.map(conflict => {
                        const selection = included[conflict.index];
                        if (!selection) return null;
                        return <article key={selection.index} className="mail-conflict">
                            <strong>{selection.draft.to.join(', ')}</strong>
                            <p>{selection.draft.subject}</p>
                            {conflict.duplicateOf !== null && <p className="warning">A matching draft is also present in this selection.</p>}
                            {conflict.matches.map(item => <div className="mail-match" key={item.id}>
                                <p><strong>{statusLabel(item.status)}</strong> &middot; {dateLabel(item.due)}</p>
                                <p className="muted">From {item.sender} &middot; Gmail account {item.account}</p>
                                <p className="muted">{item.dataset_name} &middot; {item.detail || 'Existing queue record'}</p>
                                <QueueItemActions item={item} onError={setError} onChange={resolved => {
                                    if (['gmail-scheduled', 'gmail-sent', 'sent'].includes(resolved.status)) removeDraft(selection.index);
                                    refreshConflicts();
                                }}/>
                            </div>)}
                            <Button onClick={() => removeDraft(selection.index)}>Remove from this batch</Button>
                        </article>;
                    })}
                </section>}
                <div className="mail-drafts">
                    {included.map(({ draft, index: i }) => <details key={draft.row + '-' + i} className="mail-draft">
                        <summary><strong>{draft.to.join(', ')}</strong><span>{draft.subject}</span></summary>
                        {draft.cc.length > 0 && <p>CC {draft.cc.join(', ')}</p>}
                        {draft.bcc.length > 0 && <p>BCC {draft.bcc.join(', ')}</p>}
                        <pre>{draft.body}</pre>
                    </details>)}
                </div>
            </div>
        </div>
        {error && <p className="warning" role="alert">{error}</p>}
        <label><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)}/> I approve sending these exact emails from {from || 'the selected sender'} at the selected time.</label>
        {scheduleBlocker && <p className="warning" role="status">{scheduleBlocker}</p>}
        <div className="actions">
            <Button disabled={busy} onClick={back}>Back to links</Button>
            <Button primary disabled={busy || !canSchedule} onClick={schedule}>{busy ? 'Scheduling...' : 'Schedule ' + includedDrafts.length + (includedDrafts.length === 1 ? ' email' : ' emails') + (mode === 'native' ? ' in Gmail' : '')}</Button>
        </div>
    </Modal>;
}

export function ScheduledMailDialog({ close, defaultAccount }: { close: () => void; defaultAccount: string }) {
    const { credentials, setCredentials, error, setError } = useCredentials();
    const [account, setAccount] = useState(defaultAccount);
    const [items, setItems] = useState<QueueItem[]>([]);
    const [dates, setDates] = useState<Record<string, string>>({});
    const refresh = () => api('/mail/queue').then(setItems).catch((err: Error) => setError(err.message));
    useEffect(() => {
        refresh();
        const timer = window.setInterval(refresh, 2_000);
        return () => window.clearInterval(timer);
    }, []);
    const batches = new Map<string, QueueItem[]>();
    for (const item of items) {
        const batch = batches.get(item.batch);
        if (batch) batch.push(item);
        else batches.set(item.batch, [item]);
    }

    async function cancel(batch: string) {
        if (!confirm('Cancel the remaining local or unregistered emails in this batch?')) return;
        try {
            await api('/mail/queue/' + batch + '/cancel', 'POST', {});
            refresh();
        } catch (err) { setError((err as Error).message); }
    }

    async function reschedule(batch: string) {
        const due = dates[batch];
        if (!due || !confirm('Reschedule the blocked emails for ' + new Date(due).toLocaleString() + '?')) return;
        try {
            await api('/mail/queue/' + batch + '/reschedule', 'POST', { due: new Date(due).toISOString(), confirm: true });
            refresh();
        } catch (err) { setError((err as Error).message); }
    }

    return <Modal title="Scheduled emails" close={close} wide>
        <details className="mail-draft"><summary>Sending accounts</summary>
            <AccountConnection account={account} setAccount={setAccount} credentials={credentials} onChange={setCredentials} onError={setError}/>
        </details>
        <p className="muted">Local batches use background delivery while you are signed in. Gmail entries record successful registration in Gmail Scheduled; review delivery and manage those messages in Gmail. Reconnect expired local sending accounts before the scheduled time.</p>
        {error && <p className="warning" role="alert">{error}</p>}
        {!items.length && <p>No scheduled emails yet.</p>}
        {[...batches].map(([batch, messages]) => {
            const counts: Record<string, number> = {};
            for (const item of messages) counts[item.status] = (counts[item.status] || 0) + 1;
            return <details key={batch} className="mail-draft">
                <summary>
                    <strong>{messages[0].dataset_name} &middot; {messages.length} emails</strong>
                    <span>{Object.entries(counts).map(([status, count]) => count + ' ' + statusLabel(status)).join(' · ')}</span>
                </summary>
                <p>From {messages[0].sender} &middot; {messages[0].account}</p>
                <div className="preview-scroll tall"><table><thead><tr><th>Scheduled for</th><th>Recipient</th><th>Subject</th><th>Status</th></tr></thead>
                    <tbody>{messages.map(item => <tr key={item.id}><td>{dateLabel(item.due)}</td><td title={[...item.to, ...item.cc, ...item.bcc].join(', ')}>{item.to.join(', ')}</td><td title={item.subject}>{item.subject}</td><td title={item.detail}>{statusLabel(item.status)}{item.detail ? ' — ' + item.detail : ''}{(queueResolutions(item.status).length > 0 || ['sending', 'gmail-registering'].includes(item.status)) && <details className="mail-item-control"><summary>Manage email</summary><QueueItemActions item={item} onError={setError} onChange={refresh}/></details>}</td></tr>)}</tbody>
                </table></div>
                <div className="actions">
                    {(counts.scheduled || counts.blocked || counts['gmail-pending'] || counts['gmail-retrying']) && <Button onClick={() => cancel(batch)}>Cancel remaining</Button>}
                    {messages.some(item => item.status.startsWith('gmail-')) && <a className="button" href={gmailScheduled(messages[0].account)} target="_blank" rel="noreferrer">Manage in Gmail Scheduled</a>}
                    {!!counts.blocked && <><label>New date and time<input type="datetime-local" min={localDateTime(new Date())} value={dates[batch] || ''} onChange={e => setDates({ ...dates, [batch]: e.target.value })}/></label><Button disabled={!dates[batch] || !credentials.some(c => c.account.toLowerCase() === messages[0].account.toLowerCase())} onClick={() => reschedule(batch)}>Reschedule blocked</Button></>}
                </div>
                {!!counts['gmail-failed'] && <RetryNativeBatch batch={batch} messages={messages}
                    blocked={items.some(item => nativeActive(item.status))} onRetry={refresh} onError={setError}/>}
                {!!counts['gmail-uncertain'] && <p className="warning">Review uncertain registrations in Gmail Scheduled before any additional attempt.</p>}
            </details>;
        })}
    </Modal>;
}

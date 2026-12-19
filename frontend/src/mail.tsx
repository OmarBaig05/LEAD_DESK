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

function localDateTime(date = new Date(Date.now() + 5 * 60_000)) {
    return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

function dateLabel(seconds: number) {
    return new Date(seconds * 1000).toLocaleString();
}

const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;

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
    const [account, setAccount] = useState(defaultAccount);
    const [sender, setSender] = useState(defaultSender);
    const [due, setDue] = useState(localDateTime);
    const [preview, setPreview] = useState<MailPreview | null>(null);
    const [confirmed, setConfirmed] = useState(false);
    const [busy, setBusy] = useState(false);
    const [requestId] = useState(uuid);
    const payloadKey = JSON.stringify(payload);

    useEffect(() => {
        let current = true;
        setPreview(null);
        setConfirmed(false);
        api('/mail/preview', 'POST', JSON.parse(payloadKey))
            .then(result => { if (current) setPreview(result); })
            .catch((err: Error) => { if (current) setError(err.message); });
        return () => { current = false; };
    }, [payloadKey]);

    const connected = credentials.find(c => c.account.toLowerCase() === account.trim().toLowerCase() && c.expiresAt * 1000 > Date.now());
    const selectedTime = new Date(due).getTime();
    const from = sender.trim() || account.trim();
    const canSchedule = !!preview?.drafts.length && !!connected && !!from && selectedTime > Date.now() && confirmed;

    async function schedule() {
        setBusy(true);
        setError('');
        try {
            const result = await api('/mail/schedule', 'POST', {
                ...payload, drafts: preview?.drafts, account: account.trim(), sender: from,
                due: new Date(due).toISOString(), requestId, confirm: true,
            });
            const count = result.count + (result.count === 1 ? ' email scheduled' : ' emails scheduled');
            notify(count + (result.deliveryMode === 'background-worker' ? ' ? Background worker active' : ''));
            close();
        } catch (err) {
            setError((err as Error).message);
        } finally {
            setBusy(false);
        }
    }

    return <Modal title="Schedule selected Gmail emails" close={close} wide>
        <div className="mail-layout">
            <div>
                <AccountConnection account={account} setAccount={value => { setAccount(value); setConfirmed(false); }} credentials={credentials} onChange={setCredentials} onError={setError}/>
                <label className="field">Send from address
                    <input type="email" value={sender} placeholder={account || 'Gmail sign-in address'} onChange={e => { setSender(e.target.value); setConfirmed(false); }}/>
                </label>
                <p className="muted">Use your Gmail address or an alias already verified in Gmail's Send mail as settings.</p>
                <label className="field">Send date and time ({timezone})
                    <input type="datetime-local" value={due} min={localDateTime(new Date())} onChange={e => { setDue(e.target.value); setConfirmed(false); }}/>
                </label>
                <p className="muted">The background mail worker delivers while LeadDesk is closed and your computer is running, online, and signed in. Missed sends are processed when the worker becomes available.</p>
                {!!connected && selectedTime >= connected.expiresAt * 1000 &&
                    <p className="warning">This time is after your connection expires. Renew the account before the send time or the batch will be blocked.</p>}
            </div>
            <div>
                <h3>Review {preview?.drafts.length ?? 0} emails</h3>
                {!preview && <p>Loading selected drafts...</p>}
                {preview && <div className="counts">{Object.entries(preview.counts).map(([key, value]) => <div key={key}><b>{value}</b><small>{key}</small></div>)}</div>}
                <div className="mail-drafts">
                    {preview?.drafts.map((draft, i) => <details key={draft.row + '-' + i} className="mail-draft">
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
        <div className="actions">
            <Button disabled={busy} onClick={back}>Back to links</Button>
            <Button primary disabled={busy || !canSchedule} onClick={schedule}>{busy ? 'Scheduling...' : 'Schedule ' + (preview?.drafts.length ?? 0) + (preview?.drafts.length === 1 ? ' email' : ' emails')}</Button>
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
        if (!confirm('Cancel all unsent scheduled and blocked emails in this batch?')) return;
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
        <p className="muted">Queued messages are stored locally. Background delivery continues while you are signed in, including when LeadDesk is closed. If Task Scheduler is unavailable, reopen LeadDesk after a Windows restart. Reconnect expired accounts before the scheduled time.</p>
        {error && <p className="warning" role="alert">{error}</p>}
        {!items.length && <p>No scheduled emails yet.</p>}
        {[...batches].map(([batch, messages]) => {
            const counts: Record<string, number> = {};
            for (const item of messages) counts[item.status] = (counts[item.status] || 0) + 1;
            return <details key={batch} className="mail-draft">
                <summary>
                    <strong>{messages[0].dataset_name} &middot; {messages.length} emails</strong>
                    <span>{Object.entries(counts).map(([status, count]) => count + ' ' + status).join(' · ')}</span>
                </summary>
                <p>From {messages[0].sender} &middot; {messages[0].account}</p>
                <div className="preview-scroll tall"><table><thead><tr><th>Scheduled for</th><th>Recipient</th><th>Subject</th><th>Status</th></tr></thead>
                    <tbody>{messages.map(item => <tr key={item.id}><td>{dateLabel(item.due)}</td><td title={[...item.to, ...item.cc, ...item.bcc].join(', ')}>{item.to.join(', ')}</td><td title={item.subject}>{item.subject}</td><td title={item.detail}>{item.status}{item.detail ? ' — ' + item.detail : ''}</td></tr>)}</tbody>
                </table></div>
                <div className="actions">
                    {(counts.scheduled || counts.blocked) && <Button onClick={() => cancel(batch)}>Cancel unsent</Button>}
                    {!!counts.blocked && <><label>New date and time<input type="datetime-local" min={localDateTime(new Date())} value={dates[batch] || ''} onChange={e => setDates({ ...dates, [batch]: e.target.value })}/></label><Button disabled={!dates[batch] || !credentials.some(c => c.account.toLowerCase() === messages[0].account.toLowerCase())} onClick={() => reschedule(batch)}>Reschedule blocked</Button></>}
                </div>
            </details>;
        })}
    </Modal>;
}

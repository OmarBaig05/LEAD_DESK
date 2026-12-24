import React from 'react';
import { X } from 'lucide-react';
export type LinkData = {
    url: string;
    kind: string;
};
export type Col = {
    id: string;
    name: string;
    originalName: string;
    type: string;
    override: string;
    width: number;
    hidden: boolean;
    pinned: boolean;
};
export type R = {
    id: string;
    cells: Record<string, any>;
    links: Record<string, LinkData[]>;
    original: Record<string, any>;
    originalLinks: Record<string, LinkData[]>;
    tracking: Record<string, any>;
};
export type D = {
    id: string;
    name: string;
    filename: string;
    sheet: string;
    folder: string;
    archived: boolean;
    columns: Col[];
    rows: R[];
    revision: number;
    preferences: any;
    statuses: string[];
    warnings: string[];
    notes: any[];
    mergeHistory?: any[];
};
export type F = {
    column: string;
    op: string;
    value: string;
    second?: string;
    values?: string[];
};
export const statusFields = [['status', 'Outreach status', 'category'], ['contacted', 'Contacted', 'boolean'], ['lastContacted', 'Last contacted', 'date'], ['followUp', 'Follow-up', 'date'], ['notes', 'Personal notes', 'text'], ['lastOpened', 'Last opened', 'date']];
export const kinds = ['gmail', 'mailto', 'email', 'application', 'form', 'web', 'malformed'];
export const labels: Record<string, string> = { gmail: 'Open Gmail', mailto: 'Open email', email: 'Open email', application: 'Open application', form: 'Contact form', web: 'Visit website', malformed: 'Review link' };
export const str = (v: any) => v == null ? '' : String(v);
export const uuid = () => crypto.randomUUID();
export const blank = (v: any) => !str(v).trim();
export const clone = <T,>(v: T): T => structuredClone(v);
export const newCol = (name: string): Col => ({ id: uuid(), name, originalName: name, type: 'text', override: '', width: 180, hidden: false, pinned: false });
export const newRow = (): R => ({ id: uuid(), cells: {}, links: {}, original: {}, originalLinks: {}, tracking: { status: 'Not contacted', contacted: false, lastContacted: '', followUp: '', notes: '', lastOpened: '' } });
export const value = (r: R, id: string) => id.startsWith('@') ? r.tracking[id.slice(1)] : r.cells[id];
export function extract(v: any, name = ''): LinkData[] {
    const s = str(v).trim();
    const wholeGmail = /^https?:\/\/mail\.google\.com\/[^\s<>"]+$/i.test(s);
    const urls = wholeGmail || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) ? [s] : s.match(/(?:https?:\/\/|mailto:|javascript:|file:)[^\s<>"']+/gi) || [];
    return [...new Set(urls)].map(url => { let kind = 'malformed'; try {
        if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(url))
            kind = 'email';
        else {
            const u = new URL(url);
            if (u.protocol === 'mailto:')
                kind = 'mailto';
            else if (['http:', 'https:'].includes(u.protocol) && u.hostname.includes('.') && !u.username && !u.password && !/%(?![\da-f]{2})/i.test(url)) {
                kind = u.hostname === 'mail.google.com' ? u.searchParams.get('view') === 'cm' && u.searchParams.get('to') && u.searchParams.get('su') && u.searchParams.get('body') ? 'gmail' : 'malformed' : /official application|apply now|application link/i.test(name) ? 'application' : /contact form/i.test(name) ? 'form' : 'web';
            }
        }
    }
    catch { } return { url, kind }; });
}
function dateKey(v: unknown): string {
    const text = str(v).trim();
    const iso = text.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T ].*)?$/);
    const local = text.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
    let y: number, m: number, d: number;
    if (iso) {
        [, y, m, d] = iso.map(Number);
    } else if (local) {
        const first = Number(local[1]), second = Number(local[2]);
        y = Number(local[3]);
        [d, m] = first <= 12 && second > 12 ? [second, first] : [first, second];
    } else {
        return '';
    }
    const normalized = new Date(Date.UTC(y, m - 1, d));
    return normalized.getUTCFullYear() === y && normalized.getUTCMonth() === m - 1 && normalized.getUTCDate() === d
        ? normalized.toISOString().slice(0, 10) : '';
}
export function matches(r: R, f: F) {
    const v = value(r, f.column), a = str(v).toLowerCase(), b = f.value.toLowerCase(), ls = r.links[f.column] || [];
    switch (f.op) {
        case 'contains': return a.includes(b);
        case 'not contains': return !a.includes(b);
        case 'equals': return a === b;
        case 'not equals': return a !== b;
        case 'starts': return a.startsWith(b);
        case 'ends': return a.endsWith(b);
        case 'empty': return blank(v) && !ls.length;
        case 'not empty': return !blank(v) || !!ls.length;
        case 'in': return (f.values || []).includes(str(v));
        case 'gt': return !blank(v) && Number(v) > Number(b);
        case 'lt': return !blank(v) && Number(v) < Number(b);
        case 'gte': return !blank(v) && Number(v) >= Number(b);
        case 'lte': return !blank(v) && Number(v) <= Number(b);
        case 'between': return !blank(v) && Number(v) >= Number(b) && Number(v) <= Number(f.second);
        case 'before': return !!dateKey(v) && dateKey(v) < b;
        case 'after': return !!dateKey(v) && dateKey(v) > b;
        case 'on': return !!dateKey(v) && dateKey(v) === b;
        case 'date between': return !!dateKey(v) && dateKey(v) >= b && dateKey(v) <= str(f.second);
        case 'usable': return ls.some(l => l.kind !== 'malformed');
        case 'missing': return !ls.length;
        default: return ls.some(l => l.kind === f.op);
    }
}
export async function api(path: string, method = 'GET', data?: any) { const res = await fetch('/api' + path, { method, headers: { 'X-LeadDesk': 'local', ...(data instanceof FormData ? {} : { 'Content-Type': 'application/json' }) }, body: data === undefined ? undefined : data instanceof FormData ? data : JSON.stringify(data) }); if (!res.ok) {
    const e = await res.json().catch(() => ({ detail: res.statusText }));
    throw Object.assign(Error(typeof e.detail === 'string' ? e.detail : JSON.stringify(e.detail)), { status: res.status, conflicts: e.conflicts });
} return res.json(); }
export function Button({ children, onClick, disabled = false, primary = false, title, className = '' }: any) { return <button type="button" title={title} disabled={disabled} onClick={onClick} className={(primary ? 'primary ' : '') + className}>{children}</button>; }
export function Modal({ title, close, children, wide = false }: any) { return <div className="overlay" onMouseDown={e => e.target === e.currentTarget && close()}><section className={'modal ' + (wide ? 'wide' : '')}><div className="modal-head"><h2>{title}</h2><Button title="Close" onClick={close}><X size={17}/></Button></div><div className="modal-body">{children}</div></section></div>; }
export function SelectCol({ cols, value, onChange, optional = false }: any) { return <select value={value} onChange={e => onChange(e.target.value)}><option value="">{optional ? 'Create new column / none' : 'Choose column'}</option>{cols.map((c: Col) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>; }

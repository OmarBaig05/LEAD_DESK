import { ScheduleMailDialog } from './mail';
import React, { useState, useEffect } from 'react';
import { Upload } from 'lucide-react';
import { LinkData, Col, R, D, F, statusFields, kinds, labels, str, uuid, blank, clone, newCol, newRow, value, extract, matches, api, Button, Modal, SelectCol } from './common';
export function ImportDialog({ close, notify, done, allowMerge, mergeMode }: any) {
    const [file, setFile] = useState<File | null>(null), [merge, setMerge] = useState(!!mergeMode), [encoding, setEncoding] = useState(''), [delimiter, setDelimiter] = useState(''), [data, setData] = useState<any>(null), [checked, setChecked] = useState<string[]>([]), [busy, setBusy] = useState(false), [err, setErr] = useState('');
    async function parse(f: File) { setFile(f); setBusy(true); setErr(''); try {
        const body = new FormData();
        body.append('file', f);
        body.append('encoding', encoding);
        body.append('delimiter', delimiter);
        const p = await api('/import/preview', 'POST', body);
        setData(p);
        setChecked(p.sheets.length === 1 ? [p.sheets[0].sheet] : []);
    }
    catch (e: any) {
        setErr(e.message);
    }
    finally {
        setBusy(false);
    } }
    useEffect(() => { const handler = (e: Event) => parse((e as CustomEvent).detail); window.addEventListener('leadfile', handler); return () => window.removeEventListener('leadfile', handler); }, [encoding, delimiter]);
    return <Modal title="Import spreadsheet" close={close} wide><div className="dropzone" onDragOver={e => e.preventDefault()} onDrop={e => { e.stopPropagation(); e.preventDefault(); if (e.dataTransfer.files[0])
        parse(e.dataTransfer.files[0]); }}><Upload size={24}/><label>Drop CSV or XLSX here or <input type="file" accept=".csv,.xlsx" onChange={e => e.target.files?.[0] && parse(e.target.files[0])}/></label></div><div className="form-grid"><label className="field">CSV encoding<select value={encoding} onChange={e => setEncoding(e.target.value)}><option value="">Auto</option>{['utf-8-sig', 'utf-8', 'cp1252', 'latin-1', 'utf-16', 'cp1250'].map(e => <option key={e}>{e}</option>)}</select></label><label className="field">Delimiter<select value={delimiter} onChange={e => setDelimiter(e.target.value)}><option value="">Auto</option><option value=",">Comma</option><option value=";">Semicolon</option><option value={'\t'}>Tab</option></select></label><Button disabled={!file || busy} onClick={() => file && parse(file)}>Reparse</Button></div>{busy && <p>Reading spreadsheet…</p>}{err && <p className="warning">{err}</p>}{data && <><h3>{data.filename}</h3>{allowMerge && <label><input type="checkbox" checked={merge} onChange={e => setMerge(e.target.checked)}/> Use selected sheet as a source to append or update current dataset</label>}{data.sheets.map((s: any, i: number) => <div key={s.sheet} className="sheet-preview"><div className="actions"><label><input type="checkbox" checked={checked.includes(s.sheet)} onChange={e => setChecked(e.target.checked ? [...checked, s.sheet] : checked.filter(x => x !== s.sheet))}/> <b>{s.sheet}</b></label><span>{s.count} rows · {s.columns.length} columns</span><label>Header row <input type="number" min={1} max={s.maxRow} defaultValue={s.header} onBlur={async (e) => { try {
        const result = await api('/import/header', 'POST', { token: data.token, sheet: s.sheet, header: Number(e.target.value) });
        setData({ ...data, sheets: data.sheets.map((x: any, j: number) => j === i ? result : x) });
    }
    catch (e: any) {
        setErr(e.message);
    } }}/></label></div><div className="preview-scroll"><table><thead><tr>{s.columns.map((c: Col) => <th key={c.id}>{c.name}<small>{c.type}</small></th>)}</tr></thead><tbody>{s.rows.map((r: R) => <tr key={r.id}>{s.columns.map((c: Col) => <td key={c.id}>{str(r.cells[c.id])}</td>)}</tr>)}</tbody></table></div>{s.warnings.map((w: string) => <small className="warning" key={w}>{w}</small>)}</div>)}<Button primary disabled={!checked.length || busy || (merge && checked.length !== 1)} onClick={async () => { setBusy(true); try {
        const ds = await api('/import/commit', 'POST', { token: data.token, sheets: data.sheets.filter((s: any) => checked.includes(s.sheet)).map((s: any) => ({ sheet: s.sheet, header: s.header })) });
        notify('Imported ' + ds.length + ' dataset(s)');
        done(ds, merge);
    }
    catch (e: any) {
        setErr(e.message);
    }
    finally {
        setBusy(false);
    } }}>{merge ? 'Import source and configure merge' : 'Import selected sheets'}</Button></>}</Modal>;
}
export function TrackingDialog({ d, ids, close, mutate }: any) { const [status, setStatus] = useState(d.statuses[0]), [contacted, setContacted] = useState('keep'); return <Modal title={'Update ' + ids.length + ' records'} close={close}><label className="field">Status<select value={status} onChange={e => setStatus(e.target.value)}>{d.statuses.map((s: string) => <option key={s}>{s}</option>)}</select></label><label className="field">Contacted<select value={contacted} onChange={e => setContacted(e.target.value)}><option value="keep">Keep existing</option><option value="true">Yes</option><option value="false">No</option></select></label><Button primary onClick={() => { mutate((x: D) => x.rows.filter(r => ids.includes(r.id)).forEach(r => { r.tracking.status = status; if (contacted !== 'keep') {
    r.tracking.contacted = contacted === 'true';
    if (r.tracking.contacted)
        r.tracking.lastContacted = new Date().toISOString().slice(0, 10);
} })); close(); }}>Apply</Button></Modal>; }
export function LinkDialog({ d, ids, close, notify, defaultAccount }: any) {
    const [scheduling, setScheduling] = useState(false);
    const counts = d.columns.map((c: Col) => ({ c, n: d.rows.filter((r: R) => ids.includes(r.id) && r.links[c.id]?.some(l => l.kind !== 'malformed')).length })), [column, setColumn] = useState(counts.find((x: any) => x.n)?.c.id || ''), [all, setAll] = useState(false), [kind, setKind] = useState('all'), [allLinks, setAllLinks] = useState(false), [excludeContacted, setExclude] = useState(true), [mark, setMark] = useState(false), [batch, setBatch] = useState(10), [delay, setDelay] = useState(.4), [preview, setPreview] = useState<any>(null), [job, setJob] = useState<any>(null), [err, setErr] = useState('');
    const payload = { dataset: d.id, rows: ids, column, kind, allLinks, excludeContacted, mark, batch, delay };
    useEffect(() => { const h = (e: Event) => setColumn((e as CustomEvent).detail); window.addEventListener('leadcolumn', h); return () => window.removeEventListener('leadcolumn', h); }, []);
    useEffect(() => { if (column)
        api('/links/preview', 'POST', payload).then(setPreview).catch(e => setErr(e.message)); }, [column, kind, allLinks, excludeContacted, ids.join(',')]);
    useEffect(() => { if (!job?.id)
        return; const t = setInterval(() => api('/links/job/' + job.id).then(setJob).catch(e => setErr(e.message)), 400); return () => clearInterval(t); }, [job?.id]);
    if (scheduling) return <ScheduleMailDialog payload={payload} defaultAccount={defaultAccount} defaultSender={d.preferences.alias || ''} back={() => setScheduling(false)} close={close} notify={notify}/>;
    return <Modal title="Open selected links" close={close}><label className="field">Link column<select value={column} onChange={e => setColumn(e.target.value)}><option value="">Choose column</option>{counts.filter((x: any) => all || x.n).map(({ c, n }: any) => <option key={c.id} value={c.id}>{c.name} — {n} usable rows</option>)}</select></label><label><input type="checkbox" checked={all} onChange={e => setAll(e.target.checked)}/> Show all columns</label><label className="field">Link type<select value={kind} onChange={e => setKind(e.target.value)}><option value="all">All usable links</option>{kinds.filter(k => k !== 'malformed').map(k => <option key={k}>{k}</option>)}</select></label><label><input type="checkbox" checked={allLinks} onChange={e => setAllLinks(e.target.checked)}/> All links in each cell</label><label><input type="checkbox" checked={excludeContacted} onChange={e => setExclude(e.target.checked)}/> Exclude contacted rows for Gmail</label><label><input type="checkbox" checked={mark} onChange={e => setMark(e.target.checked)}/> Mark Gmail records Draft opened</label><div className="form-grid"><label className="field">Batch size<input type="number" min={1} max={100} value={batch} onChange={e => setBatch(+e.target.value)}/></label><label className="field">Delay (seconds)<input type="number" min={.1} step={.1} value={delay} onChange={e => setDelay(+e.target.value)}/></label></div>{preview && <div className="counts">{Object.entries(preview.counts).map(([k, v]) => <div key={k}><b>{String(v)}</b><small>{k}</small></div>)}</div>}{preview?.counts.contacted > 0 && <p className="warning">Previously contacted records have Gmail drafts. Review before reopening.</p>}{err && <p className="warning">{err}</p>}{job ? <><progress value={job.position} max={job.total || 1}/><p>{job.position} / {job.total} processed · {job.requested} browser launch requests · {job.failed} failed</p><div className="actions"><Button disabled={job.running || job.cancelled || job.position >= job.total} onClick={() => api('/links/job/' + job.id + '/next', 'POST', {}).then(setJob)}>Open next batch</Button><Button disabled={job.cancelled || job.position >= job.total} onClick={() => api('/links/job/' + job.id + '/cancel', 'POST', {}).then(setJob)}>Cancel remaining</Button></div></> : <div className="actions"><Button onClick={() => navigator.clipboard.writeText((preview?.links || []).map((l: any) => l.url).join('\n')).then(() => notify('URLs copied'))}>Copy URLs</Button><Button disabled={kind !== 'gmail' || !preview?.counts.valid} onClick={() => setScheduling(true)}>Schedule emails</Button><Button primary disabled={!preview?.counts.valid} onClick={async () => { if (!confirm('Request opening ' + preview.counts.valid + ' links in your default browser?'))
        return; try {
        setJob(await api('/links/open', 'POST', { ...payload, confirm: true, confirmLarge: preview.counts.valid <= 50 || confirm('Confirm opening more than 50 links in batches?') }));
    }
    catch (e: any) {
        setErr(e.message);
    } }}>Confirm & open</Button></div>}<p className="muted">Browser launch requests do not confirm that a webpage or draft loaded.</p></Modal>;
}
export function MergeDialog({ d, list, close, done, initialSource, importSource }: any) {
    const [source, setSource] = useState(initialSource || ''), [s, setS] = useState<any>(null), [targetKeys, setT] = useState<string[]>(['']), [sourceKeys, setK] = useState<string[]>(['']), [mappings, setMappings] = useState<any[]>([{ source: '', target: '', mode: 'replace' }]), [preset, setPreset] = useState(false), [protect, setProtect] = useState<string[]>([]), [clearRedundant, setClear] = useState(false), [append, setAppend] = useState(false), [skipMatches, setSkipMatches] = useState(false), [opts, setOpts] = useState<any>({ case: true, trim: true, spaces: true, unicode: true, domain: false }), [conditions, setConditions] = useState<any[]>([]), [logic, setLogic] = useState('AND'), [plan, setPlan] = useState<any>(null), [approved, setApproved] = useState<string[]>([]), [err, setErr] = useState('');
    useEffect(() => { if (source)
        api('/datasets/' + source).then(setS).catch(e => setErr(e.message)); }, [source]);
    return <Modal title="Merge / Update" close={close} wide>{!plan ? <><label className="field">Target dataset<input readOnly value={d.name}/></label><label className="field">Source dataset<select value={source} onChange={e => setSource(e.target.value)}><option value="">Choose imported dataset</option>{list.filter((x: any) => x.id !== d.id).map((x: any) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label><Button onClick={importSource}>Import new source file</Button>{s && <><h3>Matching columns</h3>{targetKeys.map((k, i) => <div className="form-grid" key={i}><SelectCol cols={d.columns} value={k} onChange={(v: string) => setT(targetKeys.map((x, j) => i === j ? v : x))}/><SelectCol cols={s.columns} value={sourceKeys[i]} onChange={(v: string) => setK(sourceKeys.map((x, j) => i === j ? v : x))}/><Button disabled={targetKeys.length === 1} onClick={() => { setT(targetKeys.filter((_, j) => j !== i)); setK(sourceKeys.filter((_, j) => j !== i)); }}>Remove</Button></div>)}<Button onClick={() => { setT([...targetKeys, '']); setK([...sourceKeys, '']); }}>Add composite key</Button><div className="actions">{Object.entries(opts).map(([k, v]) => <label key={k}><input type="checkbox" checked={!!v} onChange={e => setOpts({ ...opts, [k]: e.target.checked })}/> {k}</label>)}</div><h3>Column mappings</h3><Button onClick={() => setMappings(s.columns.map((c: Col) => ({ source: c.id, target: d.columns.find((k: Col) => k.name.toLowerCase() === c.name.toLowerCase())?.id || '', mode: 'replace' })))}>Map columns by matching names</Button>{mappings.map((m, i) => <div key={i} className="form-grid"><SelectCol cols={s.columns} value={m.source} onChange={(v: string) => setMappings(mappings.map((x, j) => i === j ? { ...x, source: v } : x))}/><SelectCol cols={d.columns} optional value={m.target} onChange={(v: string) => setMappings(mappings.map((x, j) => i === j ? { ...x, target: v } : x))}/><select value={m.mode} onChange={e => setMappings(mappings.map((x, j) => i === j ? { ...x, mode: e.target.value } : x))}>{['replace', 'fill', 'invalid', 'clear', 'preserve', 'append', 'status'].map(k => <option key={k}>{k}</option>)}</select><Button onClick={() => setMappings(mappings.filter((_, j) => i !== j))}>Remove</Button></div>)}<Button onClick={() => setMappings([...mappings, { source: '', target: '', mode: 'replace' }])}>Add mapping</Button><label><input type="checkbox" checked={append} onChange={e => setAppend(e.target.checked)}/> Append source-only records</label><label><input type="checkbox" checked={skipMatches} onChange={e => { setSkipMatches(e.target.checked); if (e.target.checked)
        setAppend(true); }}/> Append new records only; keep existing matching records</label><label><input type="checkbox" checked={preset} onChange={e => setPreset(e.target.checked)}/> Repair Gmail drafts — preserve official applications</label>{preset && <><p>Choose additional columns explicitly containing official application or contact form links.</p>{d.columns.map((c: Col) => <label key={c.id}><input type="checkbox" checked={protect.includes(c.id)} onChange={e => setProtect(e.target.checked ? [...protect, c.id] : protect.filter(x => x !== c.id))}/> {c.name}</label>)}<label><input type="checkbox" checked={clearRedundant} onChange={e => setClear(e.target.checked)}/> Clear redundant Gmail draft</label></>}<h3>Conditional rules</h3><select value={logic} onChange={e => setLogic(e.target.value)}><option>AND</option><option>OR</option></select>{conditions.map((q, i) => <div key={i} className="form-grid"><select value={q.side} onChange={e => setConditions(conditions.map((x, j) => i === j ? { ...x, side: e.target.value, column: '' } : x))}><option>target</option><option>source</option></select><SelectCol cols={q.side === 'source' ? s.columns : d.columns} value={q.column} onChange={(v: string) => setConditions(conditions.map((x, j) => i === j ? { ...x, column: v } : x))}/><select value={q.operator} onChange={e => setConditions(conditions.map((x, j) => i === j ? { ...x, operator: e.target.value } : x))}>{['equals', 'not equals', 'contains', 'not contains', 'empty', 'not empty', 'gmail', 'malformed gmail', 'application', 'form', 'usable'].map(o => <option key={o}>{o}</option>)}</select><input value={q.value} onChange={e => setConditions(conditions.map((x, j) => i === j ? { ...x, value: e.target.value } : x))}/><Button onClick={() => setConditions(conditions.filter((_, j) => i !== j))}>Remove</Button></div>)}<Button onClick={() => setConditions([...conditions, { side: 'target', column: '', operator: 'equals', value: '' }])}>Add condition</Button><Button primary disabled={!mappings.length || mappings.some(m => !m.source) || targetKeys.some(k => !k) || sourceKeys.some(k => !k)} onClick={async () => { try {
        const p = await api('/merge/preview', 'POST', { target: d.id, source, targetKeys, sourceKeys, mappings, preset, protect, clearRedundant, append, skipMatches, conditions, logic, ...opts });
        setPlan(p);
        setApproved(p.changes.filter((c: any) => ['update', 'append'].includes(c.action)).map((c: any) => c.id));
        setErr('');
    }
    catch (e: any) {
        setErr(e.message);
    } }}>Preview changes</Button></>}</> : <><div className="counts">{Object.entries(plan.counts).map(([k, v]) => <div key={k}><b>{str(v)}</b><small>{({matches:'Exact matches',updates:'Rows to update',preserved:'Official applications preserved',invalid:'Invalid drafts skipped',unmatchedTarget:'Unmatched target rows',unmatchedSource:'Unmatched source rows',ambiguous:'Ambiguous keys'} as Record<string,string>)[k]||k}</small></div>)}</div><div className="preview-scroll tall"><table><thead><tr>{['Approve', 'Matching key', 'Existing', 'Proposed', 'Action', 'Reason'].map(k => <th key={k}>{k}</th>)}</tr></thead><tbody>{plan.changes.map((c: any) => <tr key={c.id}><td><input type="checkbox" disabled={c.action === 'skip'} checked={approved.includes(c.id)} onChange={e => setApproved(e.target.checked ? [...approved, c.id] : approved.filter(x => x !== c.id))}/></td><td>{c.key}</td><td title={str(c.existing)}>{str(c.existing)}</td><td title={str(c.proposed)}>{str(c.proposed)}</td><td>{c.action}</td><td>{c.reason}</td></tr>)}</tbody></table></div><div className="actions"><Button onClick={() => setPlan(null)}>Back</Button><Button primary disabled={!approved.length} onClick={async () => { if (confirm('Apply ' + approved.length + ' approved changes?'))
        try {
            done(await api('/merge/apply', 'POST', { id: plan.id, approved }));
        }
        catch (e: any) {
            setErr(e.message);
        } }}>Apply approved changes</Button></div></>}{err && <p className="warning">{err}</p>}</Modal>;
}
export function ExportDialog({ d, filtered, chosen, close, run }: any) { const [scope, setScope] = useState('all'), [format, setFormat] = useState('xlsx'), [visible, setVisible] = useState(true), [tracking, setTracking] = useState(false), [bom, setBom] = useState(true), [safe, setSafe] = useState(true), [labels, setLabels] = useState(false); return <Modal title="Export dataset" close={close}><label className="field">Format<select value={format} onChange={e => setFormat(e.target.value)}><option value="xlsx">Excel (.xlsx)</option><option value="csv">CSV</option></select></label><label className="field">Rows<select value={scope} onChange={e => setScope(e.target.value)}><option value="all">All records</option><option value="filtered">Filtered records</option><option value="selected">Selected records</option></select></label>{[[visible, setVisible, 'Visible columns only'], [tracking, setTracking, 'Include tracking metadata'], [safe, setSafe, 'Excel-safe text escaping'], ...(format === 'csv' ? [[bom, setBom, 'UTF-8 BOM'], [labels, setLabels, 'Include display labels']] : [])].map(([v, set, label]: any) => <label key={label}><input type="checkbox" checked={v} onChange={e => set(e.target.checked)}/> {label}</label>)}<p className="muted">Excel-safe export prefixes formula-like text with an apostrophe. Long or multiple hyperlinks may require CSV.</p><Button primary onClick={() => run({ dataset: d.id, format, rows: scope === 'selected' ? chosen : (scope === 'filtered' ? filtered : d.rows).map((r: R) => r.id), columns: d.columns.filter((c: Col) => !visible || !c.hidden).map((c: Col) => c.id), tracking, bom, safe, labels })}>Download export</Button></Modal>; }
export function GmailDialog({ d, ids, close, mutate, defaultAccount }: any) { const [recipient, setR] = useState(''), [subject, setS] = useState(''), [body, setB] = useState(''), [target, setT] = useState(''), [account, setA] = useState(defaultAccount), [results, setResults] = useState<any[]>([]), [err, setErr] = useState(''); return <Modal title="Generate / repair Gmail drafts" close={close} wide>{[[recipient, setR, 'Recipient'], [subject, setS, 'Subject'], [body, setB, 'Message'], [target, setT, 'Destination column']].map(([v, set, label]: any) => <label key={label} className="field">{label}<SelectCol cols={d.columns} value={v} onChange={set} optional={label === 'Destination column'}/></label>)}<label className="field">Gmail account<input value={account} onChange={e => setA(e.target.value)}/></label><p className="muted">{ids.length} rows. Verify the From alias manually in Gmail.</p><Button disabled={!recipient || !subject || !body} onClick={async () => { try {
    setResults(await api('/gmail/generate', 'POST', { dataset: d.id, rows: ids, recipient, subject, body, account }));
}
catch (e: any) {
    setErr(e.message);
} }}>Preview drafts</Button>{err && <p className="warning">{err}</p>}{results.length > 0 && <><p>{results.filter(r => r.url).length} complete · {results.filter(r => r.error).length} missing or invalid</p><div className="preview-scroll tall">{results.map(r => <div key={r.row} className="draft-line">{r.error || r.url}</div>)}</div><Button primary onClick={() => { if (confirm('Apply generated URLs to complete records?')) {
    mutate((x: D) => { let col = target; if (!col) {
        const c = newCol('Gmail draft');
        c.type = 'link';
        x.columns.push(c);
        col = c.id;
    } for (const p of results.filter(r => r.url)) {
        const r = x.rows.find(r => r.id === p.row)!;
        r.cells[col] = 'Open Gmail';
        r.links[col] = [{ url: p.url, kind: 'gmail' }];
    } });
    close();
} }}>Apply valid drafts</Button></>}</Modal>; }
export function MapDialog({ d, close, mutate }: any) { const [col, setCol] = useState(''), [map, setMap] = useState<Record<string, string>>({}); const vals = [...new Set<string>(d.rows.map((r: R) => str(r.cells[col])))]; return <Modal title="Map imported outreach status" close={close}><SelectCol cols={d.columns} value={col} onChange={(v: string) => { setCol(v); setMap({}); }}/>{col && vals.slice(0, 100).map(v => <label className="field" key={v}>{v || '(empty)'}<select value={map[v] || ''} onChange={e => setMap({ ...map, [v]: e.target.value })}><option value="">Keep current tracking</option>{d.statuses.map((s: string) => <option key={s}>{s}</option>)}<option value="@contacted">Contacted checkbox = true</option></select></label>)}<Button primary onClick={() => { if (confirm('Apply selected status mappings?')) {
    mutate((x: D) => x.rows.forEach(r => { const s = map[str(r.cells[col])]; if (s === '@contacted')
        r.tracking.contacted = true;
    else if (s)
        r.tracking.status = s; }));
    close();
} }}>Apply mapping</Button></Modal>; }
export function CleanDialog({ d, filtered, chosen, close, mutate }: any) {
    const [col, setCol] = useState(''), [scope, setScope] = useState('all'), [op, setOp] = useState('trim'), [a, setA] = useState(''), [b, setB] = useState(''), [other, setOther] = useState(''), [plan, setPlan] = useState<any>(null);
    const ids = scope === 'selected' ? chosen : (scope === 'filtered' ? filtered : d.rows).map((r: R) => r.id);
    function preview() { const ds = clone(d) as D; const rows = ds.rows.filter(r => ids.includes(r.id)); let changes: any[] = []; let c = ds.columns.find(c => c.id === col); if (!c)
        return; let target = col; if (op === 'split') {
        const parts = rows.map(r => str(r.cells[col]).split(a || ','));
        const width = Math.max(0, ...parts.map(v => v.length));
        if (width > 100) {
            alert('Split produces more than 100 columns. Choose a more specific delimiter.');
            return;
        }
        const newColumns = Array.from({ length: width }, (_, i) => newCol(c!.name + ' ' + (i + 1)));
        ds.columns.push(...newColumns);
        rows.forEach((r, i) => { newColumns.forEach((n, j) => { const v = parts[i][j] || ''; r.cells[n.id] = v; r.links[n.id] = extract(v, n.name); }); changes.push({ before: r.cells[col], after: parts[i].join(' | ') }); });
        setPlan({ ds, changes });
        return;
    } if (op === 'duplicate column') {
        const nc = newCol(c.name + ' copy');
        ds.columns.push(nc);
        target = nc.id;
    } if (op === 'rename column')
        c.name = a; if (op === 'remove duplicate records' || op === 'remove blank rows') {
        const seen = new Set();
        const rm = rows.filter(r => { const v = str(r.cells[col]); if (op === 'remove blank rows')
            return blank(v); if (!v || !seen.has(v)) {
            seen.add(v);
            return false;
        } return true; });
        ds.rows = ds.rows.filter(r => !rm.some(x => x.id === r.id));
        changes = rm.map(r => ({ before: str(r.cells[col]), after: 'Delete row' }));
    }
    else if (op !== 'rename column')
        for (const r of rows) {
            const before = r.cells[col];
            let after = before;
            switch (op) {
                case 'trim':
                    after = str(before).trim();
                    break;
                case 'clear':
                    after = null;
                    break;
                case 'find and replace':
                    after = a ? str(before).split(a).join(b) : before;
                    break;
                case 'text':
                    after = str(before);
                    break;
                case 'number':
                    after = !blank(before) && Number.isFinite(Number(before)) ? Number(before) : before;
                    break;
                case 'extract email':
                    after = str(before).match(/[^\s<>()@]+@[^\s<>()@]+\.[a-z]{2,}/i)?.[0] || str(r.links[col]?.find(l => l.kind === 'email' || l.kind === 'mailto')?.url).replace(/^mailto:/, '');
                    break;
                case 'extract domain':
                    try {
                        after = new URL(r.links[col]?.[0]?.url || str(before)).hostname;
                    }
                    catch {
                        after = before;
                    }
                    break;
                case 'extract hyperlinks':
                    after = (r.links[col] || []).map(l => l.url).join('\n');
                    break;
                case 'combine':
                    after = str(before) + a + str(r.cells[other]);
                    break;
                case 'copy column':
                    after = r.cells[other];
                    break;
                case 'constant':
                    after = a;
                    break;
                case 'duplicate column': break;
            }
            if (after !== before || target !== col) {
                r.cells[target] = after;
                r.links[target] = op === 'duplicate column' ? clone(r.links[col] || []) : op === 'copy column' ? clone(r.links[other] || []) : extract(after, c.name);
                changes.push({ before, after });
            }
        } setPlan({ ds, changes }); }
    return <Modal title="Clean and transform" close={close} wide><label className="field">Column<SelectCol cols={d.columns} value={col} onChange={setCol}/></label><label className="field">Scope<select value={scope} onChange={e => setScope(e.target.value)}>{['all', 'filtered', 'selected'].map(s => <option key={s}>{s}</option>)}</select></label><label className="field">Operation<select value={op} onChange={e => setOp(e.target.value)}>{['trim', 'find and replace', 'clear', 'remove blank rows', 'rename column', 'duplicate column', 'text', 'number', 'extract email', 'extract domain', 'extract hyperlinks', 'split', 'combine', 'copy column', 'constant', 'remove duplicate records'].map(s => <option key={s}>{s}</option>)}</select></label>{['find and replace', 'rename column', 'split', 'combine', 'constant'].includes(op) && <label className="field">Value / delimiter<input value={a} onChange={e => setA(e.target.value)}/></label>}{['find and replace'].includes(op) && <label className="field">Replacement / split index<input value={b} onChange={e => setB(e.target.value)}/></label>}{['combine', 'copy column'].includes(op) && <SelectCol cols={d.columns} value={other} onChange={setOther}/>}<Button disabled={!col} onClick={preview}>Preview transformation</Button>{plan && <><p>{plan.changes.length} affected records</p><div className="preview-scroll tall"><table><thead><tr><th>Before</th><th>After</th></tr></thead><tbody>{plan.changes.slice(0, 500).map((c: any, i: number) => <tr key={i}><td>{str(c.before)}</td><td>{str(c.after)}</td></tr>)}</tbody></table></div><Button primary onClick={() => { if (confirm('Apply transformation?')) {
        mutate((x: D) => { x.rows = plan.ds.rows; x.columns = plan.ds.columns; });
        close();
    } }}>Apply changes</Button></>}</Modal>;
}
export function DuplicateDialog({ d, list, close, mutate }: any) { const [keys, setKeys] = useState<Record<string, string[]>>({ [d.id]: [''] }), [domain, setDomain] = useState(false), [groups, setGroups] = useState<any[]>([]), [remove, setRemove] = useState<string[]>([]), [keep, setKeep] = useState<Record<string, string>>({}), [err, setErr] = useState(''); return <Modal title="Duplicate detection" close={close} wide><p>Choose datasets and matching keys. Composite keys are compared exactly after normalization.</p>{list.map((ds: any) => <div key={ds.id} className="sheet-preview"><label><input type="checkbox" checked={!!keys[ds.id]} onChange={e => { const n = { ...keys }; if (e.target.checked)
    n[ds.id] = [''];
else
    delete n[ds.id]; setKeys(n); }}/> {ds.name}</label>{keys[ds.id]?.map((k, i) => <SelectCol key={i} cols={ds.columns} value={k} onChange={(v: string) => setKeys({ ...keys, [ds.id]: keys[ds.id].map((x, j) => i === j ? v : x) })}/>)}{keys[ds.id] && <Button onClick={() => setKeys({ ...keys, [ds.id]: [...keys[ds.id], ''] })}>Add key</Button>}</div>)}<label><input type="checkbox" checked={domain} onChange={e => setDomain(e.target.checked)}/> Normalize website hostnames</label><Button onClick={async () => { try {
    if (Object.values(keys).some(k => k.some(v => !v) || k.length !== Object.values(keys)[0].length))
        throw Error('Select an equal number of key columns per dataset');
    setGroups(await api('/duplicates', 'POST', { keys, domain }));
    setErr('');
}
catch (e: any) {
    setErr(e.message);
} }}>Find duplicates</Button>{err && <p className="warning">{err}</p>}<p>{groups.length} duplicate groups</p>{groups.map(g => <div className="sheet-preview" key={g.key}><b>{g.key}</b><label className="field">Keep / merge into<select value={keep[g.key] || ''} onChange={e => setKeep({ ...keep, [g.key]: e.target.value })}><option value="">Choose an existing record in current dataset</option>{g.records.filter((r: any) => r.datasetId === d.id).map((r: any) => <option key={r.row} value={r.row}>{Object.values(r.values).filter(Boolean).slice(0, 3).map(str).join(' ? ')}</option>)}</select></label>{g.records.map((r: any) => <div className="dup-row" key={r.row}><label><input type="checkbox" disabled={r.datasetId !== d.id} checked={remove.includes(r.row)} onChange={e => setRemove(e.target.checked ? [...remove, r.row] : remove.filter(x => x !== r.row))}/> {r.dataset}</label><span>{r.tracking.status} · {r.tracking.lastContacted || '—'} · {r.tracking.notes}</span></div>)}</div>)}<Button disabled={!Object.values(keep).some(Boolean) || !remove.length} onClick={() => { if (confirm('Fill empty values in the chosen existing records, then delete the selected duplicate rows?')) {
    mutate((x: D) => { const deleted = new Set<string>(); for (const g of groups) {
        const target = x.rows.find(r => r.id === keep[g.key]);
        if (!target)
            continue;
        for (const record of g.records) {
            if (!remove.includes(record.row) || record.row === target.id || record.datasetId !== x.id)
                continue;
            const src = x.rows.find(r => r.id === record.row)!;
            if (!src)
                continue;
            for (const c of x.columns) {
                if (blank(target.cells[c.id]) && !blank(src.cells[c.id])) {
                    target.cells[c.id] = src.cells[c.id];
                    target.links[c.id] = clone(src.links[c.id] || []);
                }
            }
            if (src.tracking.contacted)
                target.tracking.contacted = true;
            if (str(src.tracking.lastContacted) > str(target.tracking.lastContacted))
                target.tracking.lastContacted = src.tracking.lastContacted;
            if (target.tracking.status === 'Not contacted' && src.tracking.status !== 'Not contacted')
                target.tracking.status = src.tracking.status;
            if (src.tracking.notes && src.tracking.notes !== target.tracking.notes)
                target.tracking.notes = [target.tracking.notes, src.tracking.notes].filter(Boolean).join('\n');
            deleted.add(src.id);
        }
    } x.rows = x.rows.filter(r => !deleted.has(r.id)); });
    close();
} }}>Merge selected into existing</Button><Button disabled={!remove.length} onClick={() => { if (confirm('Delete selected duplicate rows from current dataset?')) {
    mutate((x: D) => x.rows = x.rows.filter(r => !remove.includes(r.id)));
    close();
} }}>Delete selected duplicates</Button></Modal>; }

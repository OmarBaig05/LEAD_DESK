import React, { useState, useEffect, useMemo, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { useReactTable, getCoreRowModel, getSortedRowModel, getPaginationRowModel, flexRender, ColumnDef, SortingState } from '@tanstack/react-table';
import { Database, PanelLeft, Plus, Search, Filter, Columns3, Merge, Download, Upload, Undo2, Link, Sun, Moon, ChevronLeft, ChevronRight, X, MoreHorizontal, FileSpreadsheet, Check, Trash2, Copy, Settings2, ExternalLink, Clock } from 'lucide-react';
import './style.css';
import { LinkData, Col, R, D, F, statusFields, kinds, labels, str, uuid, blank, clone, newCol, newRow, value, extract, matches, api, Button, Modal, SelectCol } from './common';
import { FilterPanel, Details } from './panels';
import { ImportDialog, TrackingDialog, LinkDialog, MergeDialog, ExportDialog, GmailDialog, MapDialog, CleanDialog, DuplicateDialog } from './dialogs';
import { ScheduledMailDialog } from './mail';
type CheckboxDrag = {
    kind: 'selection' | 'contacted';
    mode: boolean;
    seen: Set<string>;
    x: number;
    y: number;
    datasetId?: string;
    gestureId?: string;
    lastRowId?: string;
};

type ContactedPreview = {
    id: string;
    datasetId: string;
    checked: boolean;
    rows: Set<string>;
};

function App() {
    const [list, setList] = useState<any[]>([]), [d, setD] = useState<D | null>(null), [modal, setModal] = useState(''), [mergeSource, setMergeSource] = useState(''), [importMerge, setImportMerge] = useState(false), [notice, setNotice] = useState(''), [sidebar, setSidebar] = useState(true), [filtersOpen, setFiltersOpen] = useState(false), [dark, setDark] = useState(localStorage.theme === 'dark'), [selected, setSelected] = useState<Set<string>>(new Set()), [includeHidden, setIncludeHidden] = useState(false), [detail, setDetail] = useState(''), [editing, setEditing] = useState(''), [activeCell, setActiveCell] = useState<{
        row: string;
        col: string;
    } | null>(null), [sorting, setSorting] = useState<SortingState>([]), [search, setSearch] = useState(''), [filters, setFilters] = useState<F[]>([]), [density, setDensity] = useState('compact'), [showArchive, setShowArchive] = useState(false);
    const searchRef = useRef<HTMLInputElement>(null), scrollRef = useRef<HTMLDivElement>(null), anchor = useRef(''), drag = useRef<CheckboxDrag | null>(null), dRef = useRef<D | null>(null), queue = useRef(Promise.resolve()), prefsTimer = useRef<any>(null), [loading, setLoading] = useState(false);
    const [localSettings, setLocalSettings] = useState<{ gmailAccount: string; senderAliases: string[] }>({ gmailAccount: '', senderAliases: [] });
    const [contactedPreviews, setContactedPreviews] = useState<ContactedPreview[]>([]);
    const contactedOverrides = useMemo(() => {
        const overrides = new Map<string, boolean>();
        for (const preview of contactedPreviews) {
            if (preview.datasetId === d?.id) {
                for (const id of preview.rows) overrides.set(id, preview.checked);
            }
        }
        return overrides;
    }, [contactedPreviews, d?.id]);

    const notify = (message: string) => { setNotice(message); setTimeout(() => setNotice(n => n === message ? '' : n), 4500); };
    const fail = (e: any) => notify(e.message || String(e));
    const refresh = () => api('/datasets').then(setList).catch(fail);
    useEffect(() => { refresh(); api('/settings').then(setLocalSettings).catch(fail); }, []);
    useEffect(() => { document.documentElement.dataset.theme = dark ? 'dark' : 'light'; localStorage.theme = dark ? 'dark' : 'light'; }, [dark]);
    function install(next: D) { dRef.current = next; setD(next); }
    async function open(id: string) { try {
        await queue.current;
        clearTimeout(prefsTimer.current);
        const current = dRef.current;
        if(current && current.id !== id) {
            const prefs = {search, filters, sorting, density};
            if(JSON.stringify([current.preferences.search||'',current.preferences.filters||[],current.preferences.sorting||[],current.preferences.density||'compact'])!==JSON.stringify([search,filters,sorting,density])) await api('/datasets/'+current.id+'/preferences','PATCH',prefs);
        }
        const next = await api('/datasets/' + id);
        install(next);
        setSelected(new Set());
        setDetail('');
        setSearch(next.preferences.search || '');
        setFilters(next.preferences.filters || []);
        setSorting(next.preferences.sorting || []);
        setDensity(next.preferences.density || 'compact');
        setIncludeHidden(false);
        setModal('');
    }
    catch (e) {
        fail(e);
    } }
    function mutate(fn: (copy: D) => void, message = 'Saved') {
        queue.current = queue.current.catch(() => { }).then(async () => { const current = dRef.current; if (!current)
            return; const next = clone(current); fn(next); try {
            const saved = await api('/datasets/' + next.id, 'PUT', next);
            install(saved);
            refresh();
            if (message)
                notify(message);
        }
        catch (e) {
            fail(e);
        } });
        return queue.current;
    }
    useEffect(() => { if (!d)
        return; clearTimeout(prefsTimer.current); const id = d.id; prefsTimer.current = setTimeout(() => { const cur = dRef.current; if (cur?.id === id && JSON.stringify([cur.preferences.search || '', cur.preferences.filters || [], cur.preferences.sorting || [], cur.preferences.density || 'compact']) !== JSON.stringify([search, filters, sorting, density])) {
        queue.current = queue.current.catch(() => { }).then(async () => { try {
            if (dRef.current?.id === id)
                install(await api('/datasets/' + id + '/preferences', 'PATCH', { search, filters, sorting, density }));
        }
        catch (e) {
            fail(e);
        } });
    } }, 650); return () => clearTimeout(prefsTimer.current); }, [search, filters, sorting, density, d?.id]);
    // Registration and delivery workers update tracking outside the current view.
    useEffect(() => {
        const id = d?.id;
        if (!id) return;
        let active = true;
        let checking = false;
        async function syncRevision() {
            if (checking || !active) return;
            checking = true;
            try {
                const { revision } = await api('/datasets/' + id + '/revision');
                const current = dRef.current;
                if (!active || !current || current.id !== id || revision <= current.revision) return;
                queue.current = queue.current.catch(() => {}).then(async () => {
                    const before = dRef.current;
                    if (!active || !before || before.id !== id || revision <= before.revision) return;
                    const next: D = await api('/datasets/' + id);
                    const latest = dRef.current;
                    if (active && latest && latest.id === id && next.revision > latest.revision) install(next);
                });
                await queue.current;
            } catch { /* A later check retries temporary connection or dataset changes. */ }
            finally { checking = false; }
        }
        const timer = window.setInterval(syncRevision, 2500);
        return () => { active = false; window.clearInterval(timer); };
    }, [d?.id]);
    const allCols = useMemo(() => [...(d?.columns || []), ...statusFields.map(([id, name, type]) => ({ id: '@' + id, name, type, override: '', width: 155, hidden: false, pinned: false, originalName: name }))], [d?.columns]);
    const filtered = useMemo(() => (d?.rows || []).filter(r => (!search || [...Object.values(r.cells), ...Object.values(r.tracking), ...Object.values(r.links).flat().map(l => l.url)].some(v => str(v).toLowerCase().includes(search.toLowerCase()))) && filters.every(f => matches(r, f))), [d, search, filters]);
    const visibleIds = useMemo(() => new Set(filtered.map(r => r.id)), [filtered]), chosen = [...selected].filter(id => includeHidden || visibleIds.has(id)), hiddenCount = [...selected].filter(id => !visibleIds.has(id)).length;
    const edit = (id: string, col: string, v: any) => mutate(x => { let r = x.rows.find(r => r.id === id)!; if (col.startsWith('@')) {
        r.tracking[col.slice(1)] = v;
        if (col === '@contacted' && v)
            r.tracking.lastContacted = new Date().toISOString().slice(0, 10);
    }
    else {
        if (r.cells[col] !== v) {
            r.cells[col] = v;
            r.links[col] = extract(v, x.columns.find(c => c.id === col)?.name);
        }
    } });
    const selectIds = (ids: string[], mode: boolean) => setSelected(old => { const next = new Set(old); ids.forEach(id => mode ? next.add(id) : next.delete(id)); return next; });
    function startDrag(e: React.MouseEvent, id: string) {
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        const mode = !selected.has(id);
        if (e.shiftKey && anchor.current) {
            const ids = table.getSortedRowModel().rows.map(r => r.id);
            const a = ids.indexOf(anchor.current), b = ids.indexOf(id);
            selectIds(a >= 0 && b >= 0 ? ids.slice(Math.min(a, b), Math.max(a, b) + 1) : [id], mode);
        } else {
            selectIds([id], mode);
        }
        anchor.current = id;
        drag.current = { kind: 'selection', mode, seen: new Set([id]), x: e.clientX, y: e.clientY };
        document.body.classList.add('dragging');
    }

    function startContactedDrag(e: React.MouseEvent, id: string, checked: boolean) {
        if (e.button !== 0 || !d) return;
        e.preventDefault();
        e.stopPropagation();
        const gestureId = uuid();
        drag.current = {
            kind: 'contacted', mode: !checked, seen: new Set([id]),
            x: e.clientX, y: e.clientY, datasetId: d.id, gestureId, lastRowId: id
        };
        setContactedPreviews(previous => [
            ...previous,
            { id: gestureId, datasetId: d.id, checked: !checked, rows: new Set([id]) }
        ]);
        document.body.classList.add('dragging');
    }

    function pass(id: string, kind: CheckboxDrag['kind']) {
        const state = drag.current;
        if (!state || state.kind !== kind) return;
        if (kind === 'selection') {
            if (state.seen.has(id)) return;
            state.seen.add(id);
            selectIds([id], state.mode);
            return;
        }

        // A fast mouse movement can jump between DOM rows without firing a
        // mouseenter for every checkbox. Include the rows crossed in between.
        const cells = Array.from(scrollRef.current?.querySelectorAll<HTMLElement>('[data-contacted]') || []);
        const from = cells.findIndex(cell => cell.dataset.contacted === state.lastRowId);
        const to = cells.findIndex(cell => cell.dataset.contacted === id);
        const crossed = from >= 0 && to >= 0
            ? cells.slice(Math.min(from, to), Math.max(from, to) + 1).map(cell => cell.dataset.contacted!)
            : [id];
        state.lastRowId = id;
        const newlyVisited = crossed.filter(rowId => !state.seen.has(rowId));
        if (!newlyVisited.length) return;

        newlyVisited.forEach(rowId => state.seen.add(rowId));
        const gestureId = state.gestureId;
        setContactedPreviews(previous => previous.map(preview =>
            preview.id === gestureId
                ? { ...preview, rows: new Set([...preview.rows, ...newlyVisited]) }
                : preview
        ));
    }

    useEffect(() => {
        function end() {
            const state = drag.current;
            drag.current = null;
            document.body.classList.remove('dragging');
            if (state?.kind !== 'contacted') return;

            // Commit once on release so a whole gesture is one undoable operation.
            const ids = new Set(state.seen);
            const date = new Date().toISOString().slice(0, 10);
            mutate(dataset => {
                if (dataset.id !== state.datasetId) return;
                for (const row of dataset.rows) {
                    if (!ids.has(row.id) || row.tracking.contacted === state.mode) continue;
                    row.tracking.contacted = state.mode;
                    if (state.mode) row.tracking.lastContacted = date;
                }
            }).finally(() => {
                setContactedPreviews(previous => previous.filter(preview => preview.id !== state.gestureId));
            });
        }

        function visit(x: number, y: number) {
            const state = drag.current;
            if (!state) return;
            const element = document.elementFromPoint(x, y);
            const selector = state.kind === 'selection' ? '[data-check]' : '[data-contacted]';
            const cell = element?.closest<HTMLElement>(selector);
            const id = state.kind === 'selection' ? cell?.dataset.check : cell?.dataset.contacted;
            if (id) pass(id, state.kind);
            else if (state.kind === 'contacted') state.lastRowId = undefined;
        }

        function move(e: MouseEvent) {
            if (!drag.current) return;
            drag.current.x = e.clientX;
            drag.current.y = e.clientY;
            visit(e.clientX, e.clientY);
        }

        window.addEventListener('mouseup', end);
        window.addEventListener('blur', end);
        window.addEventListener('mousemove', move);
        const timer = setInterval(() => {
            const state = drag.current;
            const el = scrollRef.current;
            if (!state || !el) return;
            const rect = el.getBoundingClientRect();
            if (state.y < rect.top + 45) el.scrollTop -= 22;
            else if (state.y > rect.bottom - 38) el.scrollTop += 22;
            else return;

            const x = state.kind === 'selection' ? rect.left + 20 : state.x;
            visit(x, Math.max(rect.top + 40, Math.min(rect.bottom - 5, state.y)));
        }, 35);

        return () => {
            clearInterval(timer);
            window.removeEventListener('mouseup', end);
            window.removeEventListener('mousemove', move);
            window.removeEventListener('blur', end);
            document.body.classList.remove('dragging');
        };
    }, []);
    const visibleCols = useMemo(() => [...(d?.columns || []).filter(c => !c.hidden).sort((a, b) => Number(b.pinned) - Number(a.pinned)), ...(d?.preferences.tracking === false ? [] : allCols.filter(c => c.id.startsWith('@')).slice(0, 2))], [d, allCols]);
    const defs = useMemo<ColumnDef<R>[]>(() => visibleCols.map(c => ({ id: c.id, accessorFn: r => value(r, c.id), header: c.name, size: c.width, minSize: 65, sortingFn: (a, b) => { const av = value(a.original, c.id), bv = value(b.original, c.id); return (c.override || c.type) === 'number' ? (Number(av) || 0) - (Number(bv) || 0) : str(av).localeCompare(str(bv), undefined, { numeric: true }); } })), [visibleCols]);
    const table = useReactTable({ data: filtered, columns: defs, getRowId: r => r.id, state: { sorting }, onSortingChange: setSorting, getCoreRowModel: getCoreRowModel(), getSortedRowModel: getSortedRowModel(), getPaginationRowModel: getPaginationRowModel(), initialState: { pagination: { pageIndex: 0, pageSize: 100 } }, columnResizeMode: 'onEnd', onColumnSizingChange: undefined });
    const copy = async () => { try {
        if (chosen.length) {
            const rows = [...table.getSortedRowModel().rows.map(r => r.original), ...(includeHidden ? (d?.rows || []).filter(r => !visibleIds.has(r.id)) : [])].filter(r => chosen.includes(r.id));
            await navigator.clipboard.writeText([visibleCols.map(c => c.name), ...rows.map(r => visibleCols.map(c => str(value(r, c.id))))].map(r => r.map(v => /[\t\r\n"]/g.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v).join('\t')).join('\n'));
        }
        else if (activeCell && d)
            await navigator.clipboard.writeText(str(value(d.rows.find(r => r.id === activeCell.row)!, activeCell.col)));
        notify('Copied');
    }
    catch (e) {
        fail(e);
    } };
    const undo = async () => { try {
        await queue.current;
        if (dRef.current) {
            install(await api('/datasets/' + dRef.current.id + '/undo', 'POST', {}));
            refresh();
            notify('Undone');
        }
    }
    catch (e) {
        fail(e);
    } };
    useEffect(() => { const handler = (e: KeyboardEvent) => { const typing = (e.target as HTMLElement)?.closest('input:not([type=checkbox]),textarea,select,[contenteditable]'); if (e.key === 'Escape') {
        setModal('');
        setDetail('');
        setEditing('');
    } if (e.ctrlKey && e.key === 'f') {
        e.preventDefault();
        searchRef.current?.focus();
    } if (typing)
        return; if (e.ctrlKey && e.key === 'a' && d && (e.target as HTMLElement)?.closest('.table-scroll')) {
        e.preventDefault();
        selectIds(filtered.map(r => r.id), true);
    } if (e.ctrlKey && e.key === 'c') {
        e.preventDefault();
        copy();
    } if (e.ctrlKey && e.key === 'z') {
        e.preventDefault();
        undo();
    } if (e.key === 'Delete' && activeCell && confirm('Clear selected cell?'))
        edit(activeCell.row, activeCell.col, ''); }; window.addEventListener('keydown', handler); return () => window.removeEventListener('keydown', handler); }, [d, filtered, selected, activeCell]);
    const rowDetail = d?.rows.find(r => r.id === detail);
    const close = () => setModal('');
    const menu = (id: string) => { if (id === 'merge')
        setMergeSource(''); if (id === 'import')
        setImportMerge(false); setModal(id); };
    const currentPage = table.getRowModel().rows;
    const isAll = currentPage.length > 0 && currentPage.every(r => selected.has(r.id));
    const pinLeft = (id: string) => 38 + visibleCols.filter(c => c.pinned).slice(0, visibleCols.filter(c => c.pinned).findIndex(c => c.id === id)).reduce((n, c) => n + (table.getColumn(c.id)?.getSize() || c.width), 0);
    const setLink = (rowId: string, col: string, ls: LinkData[]) => mutate(x => { x.rows.find(r => r.id === rowId)!.links[col] = ls; });
    async function exportFile(q: any) { try {
        const response = await fetch('/api/export', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-LeadDesk': 'local' }, body: JSON.stringify(q) });
        if (!response.ok)
            throw Error((await response.json()).detail);
        const url = URL.createObjectURL(await response.blob());
        const a = document.createElement('a');
        a.href = url;
        a.download = (d?.name || 'LeadDesk').replace(/[\\/:*?"<>|]/g, '-') + '.' + q.format;
        a.click();
        URL.revokeObjectURL(url);
        notify('Export downloaded');
        close();
    }
    catch (e) {
        fail(e);
    } }
    return <div className="app" onDragOver={e => { if (e.dataTransfer.types.includes('Files'))
        e.preventDefault(); }} onDrop={e => { if (e.dataTransfer.files.length) {
        e.preventDefault();
        setModal('import');
        setTimeout(() => window.dispatchEvent(new CustomEvent('leadfile', { detail: e.dataTransfer.files[0] })), 100);
    } }}>
 <header className="top"><div className="brand"><span className="brand-icon"><Database size={17}/></span>LeadDesk</div><Button title="Toggle sidebar" onClick={() => setSidebar(!sidebar)}><PanelLeft size={17}/></Button><div className="top-spacer"/><span className="local"><span /> Local workspace</span><Button title="Toggle theme" onClick={() => setDark(!dark)}>{dark ? <Sun size={17}/> : <Moon size={17}/>}</Button><Button title="Scheduled emails" onClick={() => menu('scheduled')}><Clock size={17}/> Scheduled emails</Button><Button title="Backup and restore" onClick={() => menu('backup')}><Settings2 size={17}/></Button></header>
 <div className="workspace">{sidebar && <aside className="sidebar"><div className="side-head"><span>DATASETS</span><Button title="Import dataset" onClick={() => menu('import')}><Plus size={17}/></Button></div><div className="dataset-list">{list.filter(x => showArchive || !x.archived).sort((a, b) => a.folder.localeCompare(b.folder)).map((x, i, arr) => <React.Fragment key={x.id}>{x.folder && x.folder !== arr[i - 1]?.folder && <div className="folder">{x.folder}</div>}<button className={'dataset ' + (d?.id === x.id ? 'active' : '')} onClick={() => open(x.id)}><FileSpreadsheet size={16}/><span>{x.name}<small>{x.count} rows{x.archived ? ' · archived' : ''}</small></span></button></React.Fragment>)}{!list.length && <p className="muted px-3">No datasets yet.</p>}</div><div className="side-bottom"><label><input type="checkbox" checked={showArchive} onChange={e => setShowArchive(e.target.checked)}/> Show archived</label><Button onClick={() => menu('import')}><Upload size={15}/> Import file</Button></div></aside>}
 <main className="main"><div className="dataset-head"><div><h1>{d?.name || 'Datasets'}</h1>{d && <span className="muted">{d.filename} · {d.sheet}</span>}</div>{d && <Button title="Dataset options" onClick={() => menu('dataset')}><MoreHorizontal size={18}/></Button>}</div><div className="toolbar"><Button primary onClick={() => menu('import')}><Plus size={16}/> Import</Button><div className="search"><Search size={15}/><input ref={searchRef} placeholder="Search all columns" value={search} onChange={e => setSearch(e.target.value)}/>{search && <span onClick={() => setSearch('')}><X size={14}/></span>}</div><Button disabled={!d} onClick={() => setFiltersOpen(!filtersOpen)} className={filtersOpen ? 'pressed' : ''}><Filter size={15}/> Filters {filters.length > 0 && <b>{filters.length}</b>}</Button><Button disabled={!d} onClick={() => menu('columns')}><Columns3 size={15}/> Columns</Button><Button disabled={!d} onClick={() => menu('merge')}><Merge size={15}/> Merge / Update</Button><Button disabled={!d} onClick={() => menu('export')}><Download size={15}/> Export</Button><Button disabled={!d} title="Undo" onClick={undo}><Undo2 size={16}/></Button><Button disabled={!d} title="Data tools" onClick={() => menu('tools')}><MoreHorizontal size={16}/></Button></div>
 {d && <div className="table-tools"><span>{chosen.length ? chosen.length + ' selected' : 'All records'}</span>{selected.size > 0 && <><Button onClick={() => menu('links')}><Link size={14}/> Open Links</Button><Button onClick={() => menu('tracking')}>Set status</Button><Button onClick={copy}><Copy size={14}/> Copy</Button><Button onClick={() => { if (confirm('Delete selected rows?'))
        mutate(x => { x.rows = x.rows.filter(r => !chosen.includes(r.id)); }).then(() => setSelected(new Set())); }}><Trash2 size={14}/></Button><Button onClick={() => setSelected(new Set())}>Clear</Button></>}<Button onClick={() => selectIds(filtered.map(r => r.id), true)}>Select all filtered</Button>{hiddenCount > 0 && <label><input type="checkbox" checked={includeHidden} onChange={e => setIncludeHidden(e.target.checked)}/> Include {hiddenCount} hidden</label>}<div className="top-spacer"/><select title="Row density" value={density} onChange={e => setDensity(e.target.value)}><option value="compact">Compact</option><option value="comfortable">Comfortable</option></select><Button onClick={() => mutate(x => x.rows.push(newRow()))}><Plus size={14}/> Row</Button></div>}
 <div className="content">{filtersOpen && d && <FilterPanel cols={allCols} rows={d.rows} filters={filters} setFilters={setFilters} views={d.preferences.views || {}} save={(name: string) => mutate(x => { x.preferences.views = { ...x.preferences.views, [name]: { filters, search } }; })} apply={(v: any) => { setFilters(v.filters); setSearch(v.search); }}/>}
 {!d ? <div className="empty"><FileSpreadsheet size={38}/><h2>Import a spreadsheet</h2><p>Drop a CSV or XLSX file here, or choose one from your computer.</p><Button primary onClick={() => menu('import')}><Upload size={16}/> Choose file</Button></div> : <div className={'table-scroll ' + density} ref={scrollRef} tabIndex={0}><table style={{ width: table.getTotalSize() + 38 }}><thead><tr><th className="check-col"><input aria-label="Select current page" type="checkbox" checked={isAll} onChange={() => selectIds(currentPage.map(r => r.id), !isAll)}/></th>{table.getFlatHeaders().map(h => { const c = visibleCols.find(c => c.id === h.column.id)!; return <th key={h.id} style={{ width: h.getSize(), ...(c.pinned ? { position: 'sticky', left: pinLeft(c.id), zIndex: 5 } : {}) }}><div className="th-inner" onClick={h.column.getToggleSortingHandler()}>{flexRender(h.column.columnDef.header, h.getContext())}<span>{h.column.getIsSorted() === 'asc' ? ' ↑' : h.column.getIsSorted() === 'desc' ? ' ↓' : ''}</span></div><div className="resizer" onMouseDown={e => { e.stopPropagation(); const x = e.clientX, w = h.getSize(); const up = (ev: MouseEvent) => { document.removeEventListener('mouseup', up); mutate(ds => { const col = ds.columns.find(c => c.id === h.column.id); if (col)
        col.width = Math.max(65, w + ev.clientX - x); }); }; document.addEventListener('mouseup', up); }}/></th>; })}</tr></thead><tbody>{currentPage.map(r => <tr key={r.id} className={selected.has(r.id) ? 'selected' : ''}><td className="check-col" data-check={r.id} onMouseDown={e => startDrag(e, r.id)} onMouseEnter={() => pass(r.id, 'selection')}><input aria-label={'Select row ' + r.id} type="checkbox" checked={selected.has(r.id)} readOnly tabIndex={0} onKeyDown={e => { if (e.key === ' ') {
        e.preventDefault();
        selectIds([r.id], !selected.has(r.id));
    } }}/></td>{r.getVisibleCells().map(cell => { const c = visibleCols.find(c => c.id === cell.column.id)!, v = cell.getValue(), ls = r.original.links[c.id] || [], key = r.id + c.id; return <td key={cell.id} data-contacted={c.id === '@contacted' ? r.id : undefined} onMouseEnter={c.id === '@contacted' ? () => pass(r.id, 'contacted') : undefined} title={str(v).slice(0, 500)} style={{ width: cell.column.getSize(), ...(c.pinned ? { position: 'sticky', left: pinLeft(c.id), zIndex: 2 } : {}) }} className={activeCell?.row === r.id && activeCell.col === c.id ? 'focused' : ''} onClick={() => { setActiveCell({ row: r.id, col: c.id }); setDetail(r.id); }} onDoubleClick={() => { if (c.id !== '@contacted') setEditing(key); }}>{editing === key ? <input autoFocus defaultValue={str(v)} onClick={e => e.stopPropagation()} onBlur={e => { edit(r.id, c.id, e.target.value); setEditing(''); }} onKeyDown={e => { if (e.key === 'Enter')
        e.currentTarget.blur(); if (e.key === 'Escape')
        setEditing(''); }}/> : c.id === '@contacted' ? <input type="checkbox" aria-label={'Contacted row ' + r.id} checked={contactedOverrides.get(r.id) ?? !!v} readOnly
            onMouseDown={e => startContactedDrag(e, r.id, contactedOverrides.get(r.id) ?? !!v)}
            onClick={e => { e.preventDefault(); e.stopPropagation(); }}
            onKeyDown={e => { if (e.key === ' ') { e.preventDefault(); e.stopPropagation(); edit(r.id, c.id, !(contactedOverrides.get(r.id) ?? !!v)); } }}/> : c.id === '@status' ? <span className="status">{str(v)}</span> : ls.length && (str(v).trim() === ls[0].url || !ls.some(l => str(v).includes(l.url)) || /^=HYPERLINK/i.test(str(v))) ? <span className={'link-label ' + (ls[0].kind === 'malformed' ? 'bad' : '')}><ExternalLink size={12}/>{labels[ls[0].kind] || str(v)}{ls.length > 1 ? ' +' + (ls.length - 1) : ''}</span> : <span>{str(v)}</span>}</td>; })}</tr>)}</tbody></table>{!currentPage.length && <div className="no-rows">No records match the current filters.</div>}</div>}
 {rowDetail && d && <Details row={rowDetail} d={d} account={d.preferences.account ?? localSettings.gmailAccount} close={() => setDetail('')} edit={edit} setLink={setLink} notify={notify} openLink={(col: string) => { setSelected(new Set([rowDetail.id])); menu('links'); setTimeout(() => window.dispatchEvent(new CustomEvent('leadcolumn', { detail: col })), 100); }}/>}</div>
 {d && <footer><span>{d.rows.length.toLocaleString()} total · {filtered.length.toLocaleString()} filtered · {selected.size} selected · {d.rows.filter(r => r.tracking.contacted).length} contacted</span><div className="top-spacer"/><select value={table.getState().pagination.pageSize} onChange={e => table.setPageSize(Number(e.target.value))}>{[25, 50, 100, 250].map(n => <option key={n} value={n}>{n} / page</option>)}</select><Button onClick={() => table.previousPage()} disabled={!table.getCanPreviousPage()}><ChevronLeft size={15}/></Button><span>{table.getState().pagination.pageIndex + 1} / {Math.max(1, table.getPageCount())}</span><Button onClick={() => table.nextPage()} disabled={!table.getCanNextPage()}><ChevronRight size={15}/></Button></footer>}</main></div>
 {notice && <div className="toast"><span>{notice}</span><Button onClick={() => setNotice('')}><X size={15}/></Button></div>}
 {modal === 'import' && <ImportDialog close={close} notify={notify} allowMerge={!!d} mergeMode={importMerge} done={async (ds: D[], merge: boolean) => { await refresh(); if (merge && d) {
        setMergeSource(ds[0].id);
        setModal('merge');
    }
    else
        await open(ds[0].id); }}/>}
 {modal === 'scheduled' && <ScheduledMailDialog defaultAccount={d?.preferences.account ?? localSettings.gmailAccount} close={async () => { close(); if (d) { try { install(await api('/datasets/' + d.id)); } catch (e) { fail(e); } } }}/>}
 {modal === 'backup' && <Modal title="Local data" close={close}><p>Download a SQLite backup or restore an existing backup. Restoring replaces all datasets.</p><a className="button" href="/api/backup">Download backup</a><label className="field">Restore database<input type="file" accept=".sqlite3,.db" onChange={async (e) => { if (e.target.files?.[0] && confirm('Replace all local data with this backup?')) {
        try {
            const f = new FormData();
            f.append('file', e.target.files[0]);
            await api('/restore', 'POST', f);
            install(null as any);
            refresh();
            close();
            notify('Backup restored');
        }
        catch (e) {
            fail(e);
        }
    } }}/></label></Modal>}
 {d && modal === 'dataset' && <Modal title="Dataset settings" close={close}><label className="field">Name<input defaultValue={d.name} onBlur={e => mutate(x => x.name = e.target.value)}/></label><label className="field">Folder<input defaultValue={d.folder} onBlur={e => mutate(x => x.folder = e.target.value)}/></label><label className="field">Custom statuses (one per line)<textarea defaultValue={d.statuses.join('\n')} onBlur={e => mutate(x => x.statuses = e.target.value.split('\n').filter(Boolean))}/></label><label className="field">Gmail account<input defaultValue={d.preferences.account ?? localSettings.gmailAccount} onBlur={e => mutate(x => x.preferences.account = e.target.value)}/></label><label className="field">Informational sender alias<input list="sender-aliases" defaultValue={d.preferences.alias || ''} onBlur={e => mutate(x => x.preferences.alias = e.target.value)}/><datalist id="sender-aliases">{localSettings.senderAliases.map(a => <option key={a} value={a}/>)}</datalist></label><div className="actions"><Button onClick={async () => { try {
        const n = await api('/datasets/' + d.id + '/duplicate', 'POST', {});
        refresh();
        open(n.id);
    }
    catch (e) {
        fail(e);
    } }}>Duplicate</Button><Button onClick={() => mutate(x => x.archived = !x.archived)}>{d.archived ? 'Unarchive' : 'Archive'}</Button><Button onClick={async () => { if (confirm('Permanently delete dataset?')) {
        try {
            await api('/datasets/' + d.id, 'DELETE');
            setD(null);
            dRef.current = null;
            refresh();
            close();
        }
        catch (e) {
            fail(e);
        }
    } }}>Delete</Button></div><details><summary>Import notes and warnings</summary><pre>{JSON.stringify({ notes: d.notes, warnings: d.warnings }, null, 2)}</pre></details><details><summary>Merge history</summary><pre>{JSON.stringify(d.mergeHistory||[], null, 2)}</pre></details></Modal>}
 {d && modal === 'columns' && <Modal title="Manage columns" close={close} wide><div className="actions"><Button onClick={() => { const name = prompt('Column name'); if (name)
        mutate(x => x.columns.push(newCol(name))); }}><Plus size={15}/> Add column</Button><label><input type="checkbox" checked={d.preferences.tracking !== false} onChange={e => mutate(x => x.preferences.tracking = e.target.checked)}/> Show tracking columns</label></div><div className="column-list">{d.columns.map((c, i) => <div key={c.id}><input type="checkbox" checked={!c.hidden} onChange={e => mutate(x => x.columns.find(k => k.id === c.id)!.hidden = !e.target.checked)}/><input defaultValue={c.name} onBlur={e => mutate(x => x.columns.find(k => k.id === c.id)!.name = e.target.value)}/><select value={c.override || ''} onChange={e => mutate(x => x.columns.find(k => k.id === c.id)!.override = e.target.value)}><option value="">Auto ({c.type})</option>{['text', 'category', 'number', 'boolean', 'date', 'link'].map(t => <option key={t}>{t}</option>)}</select><label><input type="checkbox" checked={c.pinned} onChange={e => mutate(x => x.columns.find(k => k.id === c.id)!.pinned = e.target.checked)}/> Pin</label><Button disabled={i === 0} onClick={() => mutate(x => { [x.columns[i - 1], x.columns[i]] = [x.columns[i], x.columns[i - 1]]; })}>↑</Button><Button disabled={i === d.columns.length - 1} onClick={() => mutate(x => { [x.columns[i + 1], x.columns[i]] = [x.columns[i], x.columns[i + 1]]; })}>↓</Button><Button onClick={() => { if (confirm('Remove column from table?'))
        mutate(x => x.columns = x.columns.filter(k => k.id !== c.id)); }}><Trash2 size={14}/></Button></div>)}</div></Modal>}
 {d && modal === 'tracking' && <TrackingDialog d={d} ids={chosen} close={close} mutate={mutate}/>}
 {d && modal === 'links' && <LinkDialog d={d} ids={chosen} defaultAccount={d.preferences.account ?? localSettings.gmailAccount} close={async () => { close(); try {
        install(await api('/datasets/' + d.id));
    }
    catch (e) {
        fail(e);
    } }} notify={notify}/>}
 {d && modal === 'merge' && <MergeDialog d={d} list={list} initialSource={mergeSource} importSource={() => { setImportMerge(true); setModal('import'); }} close={close} done={(next: D) => { install(next); refresh(); close(); notify('Merge applied'); }}/>}
 {d && modal === 'export' && <ExportDialog d={d} filtered={filtered} chosen={chosen} close={close} run={exportFile}/>}
 {d && modal === 'tools' && <Modal title="Data tools" close={close}><div className="tool-menu">{[['clean', 'Clean and transform'], ['duplicates', 'Find duplicates'], ['gmail', 'Generate Gmail drafts'], ['map', 'Map imported outreach status']].map(([id, name]) => <Button key={id} onClick={() => menu(id)}>{name}</Button>)}</div></Modal>}
 {d && modal === 'clean' && <CleanDialog d={d} filtered={filtered} chosen={chosen} close={close} mutate={mutate}/>}
 {d && modal === 'duplicates' && <DuplicateDialog d={d} list={list} close={close} mutate={mutate}/>}
 {d && modal === 'gmail' && <GmailDialog d={d} defaultAccount={d.preferences.account ?? localSettings.gmailAccount} ids={chosen.length ? chosen : filtered.map(r => r.id)} close={close} mutate={mutate}/>}
 {d && modal === 'map' && <MapDialog d={d} close={close} mutate={mutate}/>}
 </div>;
}
createRoot(document.getElementById('root')!).render(<App />);

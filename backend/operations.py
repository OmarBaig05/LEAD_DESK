import copy
import unicodedata
from collections import defaultdict
from urllib.parse import urlsplit
from .data_service import *

def normalized(value, options):
    if empty(value):
        return ''
    s = str(value)
    if options.get('unicode', True):
        s = unicodedata.normalize('NFKC', s)
    if options.get('trim', True):
        s = s.strip()
    if options.get('spaces', True):
        s = ' '.join(s.split())
    if options.get('case', True):
        s = s.casefold()
    if options.get('domain'):
        try:
            s = (urlsplit(s if '://' in s else 'https://' + s).hostname or '').removeprefix('www.')
        except ValueError:
            return ''
    return s

def index(rows, keys, options):
    result = defaultdict(list)
    for r in rows:
        k = tuple((normalized(r['cells'].get(c), options) for c in keys))
        if k and all(k):
            result[k].append(r)
    return result

def condition(r, c, operator, value=''):
    v = r['tracking'].get(c[1:]) if c.startswith('@') else r['cells'].get(c)
    a = str(v if v is not None else '').casefold()
    b = str(value).casefold()
    ls = r['links'].get(c, [])
    if operator == 'empty':
        return empty(v) and (not ls)
    if operator == 'not empty':
        return not empty(v) or bool(ls)
    if operator == 'equals':
        return a == b
    if operator == 'not equals':
        return a != b
    if operator == 'contains':
        return b in a
    if operator == 'not contains':
        return b not in a
    if operator == 'starts':
        return a.startswith(b)
    if operator == 'ends':
        return a.endswith(b)
    if operator == 'usable':
        return any((usable(l) for l in ls))
    if operator == 'missing':
        return not ls
    if operator == 'malformed gmail':
        return any(('mail.google' in l['url'] and (not gmail(l['url'])['valid']) for l in ls))
    if operator in ('gmail', 'application', 'form', 'mailto', 'email', 'web', 'malformed'):
        return any((l['kind'] == operator for l in ls))
    return False

def merge_plan(target, source, config):
    if not config.get('targetKeys') or len(config['targetKeys']) != len(config.get('sourceKeys', [])):
        raise ValueError('Choose equally sized matching keys')
    ti = index(target['rows'], config['targetKeys'], config)
    si = index(source['rows'], config['sourceKeys'], config)
    maps = copy.deepcopy(config['mappings'])
    newcols = []
    for m in maps:
        if not m.get('target'):
            c = column(next((c['name'] for c in source['columns'] if c['id'] == m['source'])))
            newcols.append(c)
            m['target'] = c['id']
    changes = []
    counts = dict(matches=0, updates=0, preserved=0, invalid=0, unmatchedTarget=0, unmatchedSource=0, ambiguous=0)
    used = set()
    for k, rs in ti.items():
        ss = si.get(k, [])
        if not ss:
            continue
        if len(rs) != 1 or len(ss) != 1:
            counts['ambiguous'] += 1
            changes.append(dict(id=uid(), key=' | '.join(k), action='skip', reason='Ambiguous matching key'))
            continue
        r, s = (rs[0], ss[0])
        used.add(r['id'])
        counts['matches'] += 1
        checks = [condition(s if q.get('side') == 'source' else r, q['column'], q['operator'], q.get('value', '')) for q in config.get('conditions', [])]
        if checks and (not (any(checks) if config.get('logic') == 'OR' else all(checks))):
            continue
        for m in maps:
            a, b = (m['target'], m['source'])
            existing = r['cells'].get(a)
            proposed = s['cells'].get(b)
            ls = s['links'].get(b, [])
            reason = 'Exact match'
            action = 'update'
            mode = m.get('mode', 'replace')
            if config.get('skipMatches'):
                action = 'skip'
                reason = 'Existing matching record retained'
            if config.get('preset') and action == 'update':
                protected = [l for cid, items in r['links'].items() for l in items if l['kind'] in ('application', 'form')]
                if protected:
                    action = 'skip'
                    reason = 'Official application or contact form preserved'
                    counts['preserved'] += 1
                    if config.get('clearRedundant') and any((l['kind'] == 'gmail' or 'mail.google.com' in l['url'] for l in r['links'].get(a, []))) and (not any((l['kind'] in ('application', 'form') for l in r['links'].get(a, [])))):
                        action = 'update'
                        proposed = None
                        ls = []
                        reason += '; redundant draft cleared'
                elif any((l['kind'] == 'web' for cid in config.get('protect', []) for l in r['links'].get(cid, []))):
                    action = 'skip'
                    reason = 'Ambiguous protected link; manual review'
                elif not any((l['kind'] == 'gmail' and gmail(l['url'])['valid'] for l in ls)):
                    action = 'skip'
                    reason = 'Invalid replacement draft'
                    counts['invalid'] += 1
                elif any((l['kind'] in ('web', 'email', 'mailto') for l in r['links'].get(a, []))):
                    action = 'skip'
                    reason = 'Ambiguous existing contact; manual review'
            if action == 'update':
                if mode == 'fill' and (not empty(existing)):
                    action = 'skip'
                    reason = 'Existing value retained'
                elif mode == 'invalid' and (not empty(existing)) and (not any((l['kind'] == 'malformed' for l in r['links'].get(a, [])))):
                    action = 'skip'
                    reason = 'Existing value not invalid'
                elif mode == 'preserve':
                    action = 'skip'
                    reason = 'Preserve rule'
                elif mode == 'clear':
                    proposed = None
                    ls = []
                elif mode == 'append':
                    proposed = str(existing or '') + str(proposed or '')
                    ls = links(proposed)
                elif mode == 'status':
                    a = '@status'
                    ls = []
            changes.append(dict(id=uid(), row=r['id'], key=' | '.join(k), column=a, existing=existing, proposed=proposed, links=ls, action=action, reason=reason))
    counts['unmatchedTarget'] = sum((len(v) for k, v in ti.items() if k not in si)) + len(target['rows']) - sum(map(len, ti.values()))
    unmatched = [r for k, rs in si.items() if k not in ti and len(rs) == 1 for r in rs]
    counts['ambiguous'] += sum((1 for k, rs in si.items() if k not in ti and len(rs) > 1)) + sum((1 for k, rs in ti.items() if k not in si and len(rs) > 1))
    counts['unmatchedSource'] = sum((len(v) for k, v in si.items() if k not in ti)) + len(source['rows']) - sum(map(len, si.values()))
    if config.get('append'):
        for s in unmatched:
            r = row([], target['columns'] + newcols)
            for a, b in zip(config['targetKeys'], config['sourceKeys']):
                r['cells'][a] = s['cells'].get(b)
                r['links'][a] = s['links'].get(b, [])
            for m in maps:
                r['cells'][m['target']] = s['cells'].get(m['source'])
                r['links'][m['target']] = s['links'].get(m['source'], [])
            r['original'] = copy.deepcopy(r['cells'])
            r['originalLinks'] = copy.deepcopy(r['links'])
            changes.append(dict(id=uid(), key='New record', action='append', reason='Unmatched source', proposed=' | '.join((str(v or '') for v in r['cells'].values())), newRow=r))
    counts['updates'] = len({c.get('row', c['id']) for c in changes if c['action'] in ('update', 'append')})
    return dict(id=uid(), target=target['id'], source=source['id'], sourceName=source['name'], revision=target['revision'], columns=newcols, changes=changes, counts=counts)

def apply_plan(d, p, approved):
    approved_changes = [c for c in p['changes'] if c['id'] in approved and c['action'] in ('update', 'append')]
    d['columns'] += [col for col in p['columns'] if any((c.get('column') == col['id'] or col['id'] in c.get('newRow', {}).get('cells', {}) for c in approved_changes))]
    rs = {r['id']: r for r in d['rows']}
    for c in p['changes']:
        if c['id'] not in approved:
            continue
        if c['action'] == 'append':
            d['rows'].append(c['newRow'])
        if c['action'] == 'update':
            r = rs[c['row']]
            col = c['column']
            if col.startswith('@'):
                r['tracking'][col[1:]] = c['proposed']
            else:
                r['cells'][col] = c['proposed']
                r['links'][col] = c['links']

def duplicate_groups(datasets, keys, options):
    groups = defaultdict(list)
    for d in datasets:
        for k, rs in index(d['rows'], keys[d['id']], options).items():
            groups[k].extend((dict(dataset=d['name'], datasetId=d['id'], row=r['id'], tracking=r['tracking'], values=r['cells']) for r in rs))
    return [dict(key=' | '.join(k), records=rs) for k, rs in groups.items() if len(rs) > 1]

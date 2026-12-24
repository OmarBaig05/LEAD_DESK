import csv
import io
import re
import uuid
import zipfile
from collections import Counter
from datetime import date, datetime
from urllib.parse import urlsplit, parse_qs, urlencode, unquote
from openpyxl import load_workbook, Workbook
from openpyxl.styles import Font, PatternFill, Alignment
STATUSES = ['Not contacted', 'Draft opened', 'Contacted', 'Follow-up needed', 'Replied', 'Interested', 'Not interested', 'Applied', 'Closed']
EMAIL = re.compile('^[^\\s@,;]+@[^\\s@,;]+\\.[^\\s@,;]+$')
URL = re.compile('(?:https?://|mailto:|javascript:|file:)[^\\s<>"\\\']+', re.I)
GMAIL_CELL_URL = re.compile(r'https?://mail\.google\.com/[^\s<>"]+', re.I)
LITERAL_TARGET = re.compile('^=HYPERLINK\\s*\\(\\s*"((?:[^"]|"")*)"\\s*(?:[,;]|\\))', re.I)
FORMULA = re.compile('^=HYPERLINK\\s*\\(\\s*"((?:[^"]|"")*)"\\s*[,;]\\s*"((?:[^"]|"")*)"\\s*\\)$', re.I)

def uid():
    return uuid.uuid4().hex

def now():
    return datetime.now().isoformat(timespec='seconds')

def val(value):
    if isinstance(value, (date, datetime)):
        return value.isoformat()
    return value if isinstance(value, (str, int, float, bool)) or value is None else str(value)

def empty(value):
    return value is None or str(value).strip() == ''

def gmail(url, account=None, expected=None):
    errors, warnings = ([], [])
    try:
        p = urlsplit(url)
        if p.scheme not in ('https', 'http') or p.hostname != 'mail.google.com' or p.username or p.password:
            errors.append('Invalid Gmail host or scheme')
        if re.search('%(?![0-9a-fA-F]{2})', url):
            errors.append('Malformed URL encoding')
        q = parse_qs(p.query, keep_blank_values=True, errors='strict')
        if p.fragment.startswith('compose='):
            for k, values in parse_qs(p.fragment, keep_blank_values=True).items():
                q.setdefault(k, []).extend(values)
        if q.get('view') != ['cm'] and 'compose' not in q:
            errors.append('Missing compose action')
        for k, values in q.items():
            if len(values) > 1:
                warnings.append('Duplicate parameter: ' + k)
                if len(set(values)) > 1:
                    errors.append('Conflicting parameter: ' + k)
        data = {k: q.get(param, [''])[0] for k, param in [('recipient', 'to'), ('subject', 'su'), ('body', 'body'), ('account', 'authuser'), ('cc', 'cc'), ('bcc', 'bcc')]}
        for k in ['recipient', 'subject', 'body']:
            if not data[k].strip():
                warnings.append('Missing ' + k)
        for k in ['recipient', 'cc', 'bcc']:
            if data[k] and (not all((EMAIL.fullmatch(e.strip()) for e in data[k].split(',')))):
                errors.append('Invalid ' + k)
        if account and data['account'] and (data['account'] != account):
            warnings.append('Unexpected account')
        for k, v in (expected or {}).items():
            if v and k in data and (str(v).replace('\r\n', '\n') != data[k].replace('\r\n', '\n')):
                warnings.append('Mismatch: ' + k)
    except (ValueError, UnicodeError):
        data = {}
        errors.append('Malformed Gmail URL')
    return dict(data, errors=errors, warnings=warnings, valid=not errors and (not warnings))

def generate(recipient, subject, body, account=''):
    if not recipient or not all((EMAIL.fullmatch(e.strip()) for e in recipient.split(','))) or (not subject.strip()) or (not body.strip()):
        raise ValueError('Recipient, subject and body must be complete')
    params = dict(view='cm', fs='1', to=recipient, su=subject, body=body)
    if account:
        params['authuser'] = account
    return 'https://mail.google.com/mail/?' + urlencode(params)

def classify(url, label='', column=''):
    if EMAIL.fullmatch(url):
        return 'email'
    try:
        p = urlsplit(url)
        if not re.search('[\\x00-\\x20\\x7f]', url) and (not re.search('%(?![0-9a-fA-F]{2})', url)):
            if p.scheme == 'mailto' and all((EMAIL.fullmatch(a.strip()) for a in unquote(p.path).split(','))):
                return 'mailto'
            if p.scheme in ('http', 'https') and p.hostname and ('.' in p.hostname) and (not p.username) and (not p.password):
                if p.hostname == 'mail.google.com' or ('view=cm' in p.query and ('to=' in p.query or 'su=' in p.query or 'body=' in p.query)):
                    return 'gmail' if gmail(url)['valid'] else 'malformed'
                hint = (label + ' ' + column).lower()
                if re.search('official application|apply now|open application|application / form|application link', hint):
                    return 'application'
                if re.search('contact form|form link', hint):
                    return 'form'
                return 'web'
    except ValueError:
        pass
    return 'malformed'

def links(value, native=None, column=''):
    label = str(value or '')
    formula = FORMULA.fullmatch(label)
    if formula:
        label = formula[2].replace('""', '"')
    found = []
    if native:
        found.append(native)
    elif GMAIL_CELL_URL.fullmatch(label.strip()):
        found.append(label.strip())
    elif EMAIL.fullmatch(label):
        found.append(label)
    else:
        found.extend(URL.findall(label))
    if not native and (not found):
        found.extend(re.findall('(?<![\\w@])[\\w.+-]+@[\\w.-]+\\.[A-Za-z]{2,}(?![\\w@])', label))
    return [dict(url=u, kind=classify(u, label, column)) for u in dict.fromkeys(found)]


def restore_gmail_links(d):
    """Recover cached links truncated by the old apostrophe-delimited extractor."""
    for r in d['rows']:
        for cells_key, links_key in (('cells', 'links'), ('original', 'originalLinks')):
            metadata = r.get(links_key, {})
            for col, value in r.get(cells_key, {}).items():
                if not isinstance(value, str) or "'" not in value or not GMAIL_CELL_URL.fullmatch(value.strip()):
                    continue
                full = value.strip()
                if not gmail(full)['valid']:
                    continue
                old = [dict(url=u, kind=classify(u)) for u in dict.fromkeys(URL.findall(value))]
                if metadata.get(col) == old:
                    metadata[col] = links(full)
    return d

def usable(link):
    u = link['url']
    kind = classify(u)
    return kind in ('gmail', 'email', 'mailto', 'web') and link.get('kind') not in ('malformed', 'empty')

def destination(link):
    return 'mailto:' + link['url'] if EMAIL.fullmatch(link['url']) else link['url']

def column(name, inferred='text'):
    return dict(id=uid(), name=name, originalName=name, type=inferred, override='', width=180, hidden=False, pinned=False)

def infer(values):
    values = [v for v in values if not empty(v)]
    if not values:
        return 'text'

    def kind(v):
        if isinstance(v, bool) or str(v).lower() in ('true', 'false'):
            return 'boolean'
        if re.match(r'^\d{4}[-/]\d{1,2}[-/]\d{1,2}(?:[T ].*)?$|^\d{1,2}[-/.]\d{1,2}[-/.]\d{4}$', str(v)):
            return 'date'
        try:
            float(v)
            return 'number'
        except (ValueError, TypeError):
            pass
        if any(str(v).strip() == link['url'] for link in links(v)):
            return 'link'
        return 'text'
    k, n = Counter(map(kind, values)).most_common(1)[0]
    if n / len(values) < 0.65:
        return 'text'
    if k == 'text' and len(set(map(str, values))) <= min(50, max(5, len(values) // 3)):
        return 'category'
    return k

def row(values, cols, natives=None, index=None):
    cells = {c['id']: val(values[i]) if i < len(values) else None for i, c in enumerate(cols)}
    metadata = {}
    for i, c in enumerate(cols):
        found = links(cells[c['id']], (natives or {}).get(i), c['name'])
        if found:
            metadata[c['id']] = found
    return dict(id=uid(), cells=cells, links=metadata, original=dict(cells), originalLinks=metadata.copy(), sourceRow=index, tracking=dict(status=STATUSES[0], contacted=False, lastContacted='', followUp='', notes='', lastOpened=''))

def read_file(content, filename, encoding='', delimiter=''):
    if filename.lower().endswith('.csv'):
        warning = []
        if encoding:
            decoded = content.decode(encoding).lstrip('\ufeff')
        else:
            for enc in ('utf-16', 'utf-8-sig', 'cp1252', 'latin-1') if content.startswith((b'\xff\xfe', b'\xfe\xff')) else ('utf-8-sig', 'cp1252', 'latin-1'):
                try:
                    decoded = content.decode(enc)
                    encoding = enc
                    break
                except UnicodeDecodeError:
                    pass
        if encoding not in ('utf-8', 'utf-8-sig'):
            warning.append('Decoded using ' + encoding)
        csv.field_size_limit(20000000)
        if not delimiter:
            try:
                delimiter = csv.Sniffer().sniff(decoded[:65536], delimiters=',;\t').delimiter
            except csv.Error:
                # Title lines and notes can make Sniffer reject otherwise valid CSV.
                # Prefer the delimiter yielding a repeated nontrivial record width.
                scores = {}
                for candidate in (',', ';', '\t'):
                    sample = csv.reader(io.StringIO(decoded[:1000000], newline=''), delimiter=candidate)
                    widths = Counter(len(record) for record in sample if len(record) > 1)
                    scores[candidate] = max(((count, width) for width, count in widths.items()), default=(0, 0))
                delimiter = max(scores, key=scores.get)
                warning.append('Delimiter inferred from repeated row widths; check preview')
        rows = [(r, {}) for r in csv.reader(io.StringIO(decoded, newline=''), delimiter=delimiter, strict=True)]
        return {'CSV': (rows, warning)}
    if not filename.lower().endswith('.xlsx'):
        raise ValueError('Choose CSV or XLSX')
    with zipfile.ZipFile(io.BytesIO(content)) as archive:
        if sum((item.file_size for item in archive.infolist())) > 250000000:
            raise ValueError('Expanded XLSX exceeds 250 MB')
    book = load_workbook(io.BytesIO(content), data_only=False, keep_links=False)
    result = {}
    for sheet in book:
        if sheet.max_row * sheet.max_column > 2000000:
            raise ValueError('Worksheet exceeds 2 million cells')
        rows = []
        warnings = []
        for cells in sheet.iter_rows():
            values = []
            natives = {}
            for i, c in enumerate(cells):
                v = val(c.value)
                if c.hyperlink and c.hyperlink.target:
                    natives[i] = c.hyperlink.target
                if c.data_type == 'f':
                    m = LITERAL_TARGET.match(str(v))
                    if m:
                        natives[i] = m[1].replace('""', '"')
                    else:
                        warnings.append(f'Formula retained as text at {c.coordinate}')
                values.append(v)
            rows.append((values, natives))
        result[sheet.title] = (rows, warnings)
    return result

def detect_header(rows):
    best = (float('-inf'), 0)
    for i, (cells, _) in enumerate(rows[:40]):
        filled = [v for v in cells if not empty(v)]
        if not filled:
            continue
        text = sum((isinstance(v, str) and len(v) < 80 and (not links(v)) and (not re.fullmatch('[\\d.]+', v)) for v in filled))
        next_rows = rows[i + 1:i + 4]
        follow = sum((sum((not empty(v) for v in r)) for r, _ in next_rows)) / max(1, len(next_rows))
        score = 2 * len(filled) + 2 * text + min(follow, len(filled)) - i * 0.12
        if score > best[0]:
            best = (score, i)
    return best[1] + 1

def dataset(filename, sheet, rows, header=None, warnings=None):
    header = header or detect_header(rows)
    if not rows:
        rows = [([], {})]
        header = 1
    if not 1 <= header <= len(rows):
        raise ValueError('Header row out of range')
    width = max((max([i + 1 for i, v in enumerate(r) if not empty(v) or i in l], default=0) for r, l in rows), default=0)
    if not width:
        width = 1
    headings = rows[header - 1][0]
    cols = []
    names = Counter()
    used_names = set()
    for i in range(width):
        original = str(headings[i]) if i < len(headings) and (not empty(headings[i])) else ''
        name = original or f'Column {i + 1}'
        names[name] += 1
        display = name if names[name] == 1 else f'{name} ({names[name]})'
        suffix = names[name]
        while display in used_names:
            suffix += 1
            display = f'{name} ({suffix})'
        used_names.add(display)
        c = column(display, infer([r[i] if i < len(r) else None for r, _ in rows[header:]]))
        c['originalName'] = original
        if any((i in l for _, l in rows[header:])):
            c['type'] = 'link'
        cols.append(c)
    imported = [row(r, cols, l, i) for i, (r, l) in enumerate(rows[header:], header + 1) if any((not empty(v) for v in r)) or l]
    notes = [dict(row=i, values=r, links=l) for i, (r, l) in enumerate(rows[:header - 1], 1) if any((not empty(v) for v in r)) or l]
    warn = list(warnings or [])
    if notes:
        warn.append(f'{len(notes)} pre-header rows retained as import notes')
    if len(imported) < len(rows) - header:
        warn.append(f'{len(rows) - header - len(imported)} entirely empty rows omitted')
    if any((not c['originalName'] for c in cols)) or any((n > 1 for n in names.values())):
        warn.append('Missing or repeated headings given distinct display names')
    return dict(id=uid(), name=filename.rsplit('.', 1)[0] + (' / ' + sheet if sheet != 'CSV' else ''), filename=filename, sheet=sheet, imported=now(), header=header, notes=notes, columns=cols, originalColumns=[c.copy() for c in cols], rows=imported, warnings=warn, folder='', archived=False, preferences={}, statuses=STATUSES.copy(), revision=0)

def export_data(d, ids, column_ids, tracking=False, fmt='csv', bom=True, safe=True, labels=False):
    cols = [c for c in d['columns'] if c['id'] in column_ids]
    rows = [r for r in d['rows'] if r['id'] in ids]
    track = ['status', 'contacted', 'lastContacted', 'followUp', 'notes', 'lastOpened'] if tracking else []
    heads = [c['name'] for c in cols]
    if fmt == 'csv' and labels:
        heads += [c['name'] + ' (display label)' for c in cols]
    heads += track

    def escape(v):
        return "'" + v if safe and isinstance(v, str) and v.lstrip().startswith(('=', '+', '-', '@')) else v
    def display_value(v):
        formula = FORMULA.fullmatch(v) if isinstance(v, str) else None
        return formula[2].replace('""', '"') if formula else v

    def csv_value(r, column_id):
        v = r['cells'].get(column_id)
        destinations = [link['url'] for link in r['links'].get(column_id, [])]
        if not destinations:
            return v
        if isinstance(v, str) and LITERAL_TARGET.match(v):
            return '\n'.join(destinations)
        missing = [url for url in destinations if url not in str(v or '')]
        # Links embedded in a message are already present; preserve the entire message.
        if len(missing) < len(destinations):
            return '\n'.join([str(v or ''), *missing]) if missing else v
        return '\n'.join(destinations)

    if fmt == 'csv':
        out = io.StringIO(newline='')
        writer = csv.writer(out)
        writer.writerow([escape(h) for h in heads])
        for r in rows:
            values = [csv_value(r, c['id']) for c in cols]
            if labels:
                values += [display_value(r['cells'].get(c['id'])) for c in cols]
            writer.writerow([escape(v) for v in values + [r['tracking'].get(k) for k in track]])
        return out.getvalue().encode('utf-8-sig' if bom else 'utf-8')
    w = Workbook()
    s = w.active
    s.title = 'Leads'
    s.freeze_panes = 'A2'
    s.append([escape(h) for h in heads])
    for cell in s[1]:
        cell.data_type = 's'
    for r in rows:
        s.append([None] * len(heads))
        for i, c in enumerate(cols, 1):
            v = display_value(r['cells'].get(c['id']))
            ls = r['links'].get(c['id'], [])
            # Raw links within longer text remain in the cell content.
            external = [link for link in ls if link['url'] not in str(v or '') or str(v).strip() == link['url']]
            if len(external) > 1 or any(len(link['url']) > 2079 for link in external):
                raise ValueError('Excel cannot reliably preserve one or more hyperlinks; use CSV export')
            if isinstance(v, str) and len(escape(v)) > 32767:
                raise ValueError('Excel cell exceeds 32767 characters; use CSV export')
            cell = s.cell(s.max_row, i, escape(v))
            if isinstance(v, str):
                cell.data_type = 's'
            if external and usable(external[0]):
                cell.hyperlink = destination(external[0])
                cell.style = 'Hyperlink'
            elif external and external[0]['url'] != v:
                raise ValueError('Invalid hyperlink destination would be lost; use CSV export')
            cell.alignment = Alignment(vertical='top', wrap_text=True)
        for j, k in enumerate(track, len(cols) + 1):
            v = r['tracking'].get(k)
            if isinstance(v, str) and len(escape(v)) > 32767:
                raise ValueError('Excel text exceeds cell limit')
            cell = s.cell(s.max_row, j, escape(v))
            if isinstance(v, str):
                cell.data_type = 's'
    for c in s[1]:
        c.font = Font(bold=True, color='FFFFFF')
        c.fill = PatternFill('solid', fgColor='294B48')
        s.column_dimensions[c.column_letter].width = 24
    b = io.BytesIO()
    w.save(b)
    return b.getvalue()

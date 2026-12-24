import io
import os
import tempfile
from pathlib import Path
from openpyxl import Workbook, load_workbook
from backend.data_service import *
from backend.operations import *

def ds(headers, rows):
    return dataset('test.csv','CSV',[(headers,{})]+[(r,{}) for r in rows],1)

def test_arbitrary_csv():
    for n in [3,20,30]:
        names=[f'Field {i}' for i in range(n)]
        raw=(';'.join(names)+'\n'+';'.join('value' for _ in names)).encode('utf-8-sig')
        rows,w=read_file(raw,'test.csv')['CSV']
        d=dataset('test.csv','CSV',rows)
        assert len(d['columns'])==n and len(d['rows'])==1

def test_workbook_headers_hyperlinks():
    w=Workbook();s=w.active;s.title='Leads';s.append(['Title']);s.append(['Notes']);s.append([]);s.append(['Company','Contact','Contact',None,'Message'])
    u=generate('hello@example.com','Hei','Hei!\nÆ Ø Å')
    s.append(['Company A','Open Gmail','=HYPERLINK("https://example.com/apply","Apply now")','Other','Hei!\nÆ Ø Å'])
    s['B5'].hyperlink=u
    w.create_sheet('Other').append(['Business','Country','Website'])
    b=io.BytesIO();w.save(b)
    sheets=read_file(b.getvalue(),'demo.xlsx')
    assert len(sheets)==2
    rows,ws=sheets['Leads'];d=dataset('demo.xlsx','Leads',rows,warnings=ws)
    assert d['header']==4
    assert len({c['name'] for c in d['columns']})==5
    r=d['rows'][0]
    assert r['links'][d['columns'][1]['id']][0]['url']==u
    assert r['links'][d['columns'][2]['id']][0]['url']=='https://example.com/apply'
    assert r['cells'][d['columns'][4]['id']]=='Hei!\nÆ Ø Å'

def test_gmail():
    message='Hei Åse\n\nhttps://example.com/?a=1&b=2 + %'
    url=generate('test@example.com','Hæ & hello',message,'sender@example.com')
    parsed=gmail(url,'sender@example.com')
    assert parsed['account'] == 'sender@example.com'
    assert gmail(generate('test@example.com', 'Subject', 'Body'))['account'] == ''
    assert parsed['valid'] and parsed['body']==message and parsed['subject']=='Hæ & hello'
    assert not gmail(url.replace('mail.google.com','example.com'))['valid']
    assert not gmail(url+'&to=other@example.com')['valid']
    assert not gmail('https://mail.google.com/mail/?view=cm')['valid']
    assert classify('https://example.com','Official application')=='application'
    assert classify('https://example.com','Research source')=='web'
    assert classify('test@example.com')=='email'
    assert classify('javascript:alert(1)')=='malformed'


def test_gmail_links_with_literal_apostrophes(tmp_path, monkeypatch):
    from backend import main
    monkeypatch.setattr(main, 'DB', tmp_path / 'test.sqlite3')
    message = "Here's the full message.\n\nI'll follow up next week."
    url = generate('test@example.com', "Let's talk", message).replace('%27', "'")
    d = ds(['Outreach'], [[url]])
    col = d['columns'][0]['id']
    r = d['rows'][0]
    assert r['links'][col] == [{'url': url, 'kind': 'gmail'}]
    assert gmail(r['links'][col][0]['url'])['body'] == message

    # Simulate metadata saved by the previous CSV importer.
    truncated = [{'url': u, 'kind': classify(u)} for u in URL.findall(url)]
    r['links'][col] = truncated
    r['originalLinks'][col] = truncated
    main.save(d)
    restored = main.get(d['id'])['rows'][0]
    assert restored['links'][col] == restored['originalLinks'][col] == links(url)
    plan = main.link_plan({'dataset': d['id'], 'rows': [r['id']], 'column': col, 'kind': 'gmail'})
    assert plan['links'][0]['url'] == url
    assert gmail(plan['links'][0]['url'])['body'] == message

    # An explicitly edited link must be preserved.
    d['rows'][0]['links'][col] = links(generate('test@example.com', 'Edited', 'New message'))
    main.save(d, d['revision'])
    assert main.get(d['id'])['rows'][0]['links'][col] == d['rows'][0]['links'][col]

def test_merge_preserves_application_and_status():
    url=generate('test@example.com','Hello','Message')
    t=ds(['Company','Contact'],[['A','https://mail.google.com/mail/?view=cm'],['B','https://example.com'],['C',url],['D',''],['E',''],['E','']])
    s=ds(['Business Name','Draft'],[[k,url] for k in 'ABCDE'])
    tc=t['columns'][1]['id'];sc=s['columns'][1]['id']
    t['rows'][1]['links'][tc][0]['kind']='application'
    t['rows'][0]['tracking']['contacted']=True
    p=merge_plan(t,s,dict(targetKeys=[t['columns'][0]['id']],sourceKeys=[s['columns'][0]['id']],mappings=[dict(source=sc,target=tc)],preset=True))
    assert p['counts']['preserved']==1 and p['counts']['ambiguous']==1
    apply_plan(t,p,{c['id'] for c in p['changes']})
    assert t['rows'][0]['tracking']['contacted'] and t['rows'][0]['links'][tc][0]['url']==url
    assert t['rows'][1]['cells'][tc]=='https://example.com'
    assert t['rows'][3]['cells'][tc]==url
    assert t['rows'][4]['cells'][tc]==''
    groups=duplicate_groups([t,s],{t['id']:[t['columns'][0]['id']],s['id']:[s['columns'][0]['id']]},{})
    assert len(groups)==5

def test_exports():
    d=ds(['Label','Message'],[['https://example.com','Hei Æ\nline two']])
    ids={r['id'] for r in d['rows']}; cols={c['id'] for c in d['columns']}
    csvbytes=export_data(d,ids,cols)
    assert list(csv.reader(io.StringIO(csvbytes.decode('utf-8-sig'))))[1][1]=='Hei Æ\nline two'
    book=load_workbook(io.BytesIO(export_data(d,ids,cols,fmt='xlsx')))
    assert book.active['A2'].hyperlink.target=='https://example.com'
    assert book.active['B2'].value=='Hei Æ\nline two'

def test_api(tmp_path,monkeypatch):
    from backend import main
    from fastapi.testclient import TestClient
    monkeypatch.setattr(main,'DB',tmp_path/'test.sqlite3')
    monkeypatch.setattr(main,'DATA',tmp_path)
    launched=[]
    monkeypatch.setattr(main.webbrowser,'open_new_tab',lambda u: launched.append(u) or True)
    client=TestClient(main.app,base_url='http://127.0.0.1:8000',headers={'X-LeadDesk':'local'})
    assert client.get('/api/settings').json() == {'gmailAccount': '', 'senderAliases': []}
    (tmp_path/'local-settings.json').write_text(
        '{"gmailAccount":"sender@example.com","senderAliases":["alias@example.com"]}',
        encoding='utf-8',
    )
    assert client.get('/api/settings').json() == {
        'gmailAccount': 'sender@example.com',
        'senderAliases': ['alias@example.com'],
    }
    drafts_dataset = main.save(ds(['Recipient', 'Subject', 'Body'], [['test@example.com', 'Subject', 'Body']]))
    query = {
        'dataset': drafts_dataset['id'],
        'rows': [drafts_dataset['rows'][0]['id']],
        **dict(zip(('recipient', 'subject', 'body'), (c['id'] for c in drafts_dataset['columns']))),
    }
    draft = client.post('/api/gmail/generate', json=query).json()[0]
    assert gmail(draft['url'])['account'] == 'sender@example.com'
    draft = client.post('/api/gmail/generate', json={**query, 'account': ''}).json()[0]
    assert gmail(draft['url'])['account'] == ''
    resp=client.post('/api/import/preview',files={'file':('test.csv',b'Company,Contact\nA,https://example.com\nB,https://example.com\nC,\nD,javascript:bad')})
    assert resp.status_code==200,resp.text
    p=resp.json();result=client.post('/api/import/commit',json={'token':p['token'],'sheets':[{'sheet':'CSV','header':1}]}).json();d=result[0]
    q={'dataset':d['id'],'rows':[r['id'] for r in d['rows']],'column':d['columns'][1]['id']}
    preview=client.post('/api/links/preview',json=q).json()
    assert preview['counts']=={'selected':4,'valid':1,'missing':1,'invalid':1,'duplicates':1,'contacted':0}
    opened=client.post('/api/links/open',json={**q,'confirm':True,'delay':.1}).json()
    import time
    for _ in range(50):
        if not client.get('/api/links/job/'+opened['id']).json()['running']: break
        time.sleep(.05)
    assert launched==['https://example.com']
    saved=client.get('/api/datasets/'+d['id']).json();saved['name']='Updated'
    assert client.put('/api/datasets/'+d['id'],json=saved).status_code==200
    assert client.post('/api/datasets/'+d['id']+'/undo',json={}).json()['name']==d['name']
    assert main.get(d['id'])['name']==d['name']
    assert client.post('/api/links/open',headers={'Origin':'https://evil.example'},json={**q,'confirm':True}).status_code==403
def test_merge_api_transaction_and_backup(tmp_path, monkeypatch):
    from backend import main
    from fastapi.testclient import TestClient
    monkeypatch.setattr(main,'DB',tmp_path/'test.sqlite3')
    monkeypatch.setattr(main,'DATA',tmp_path)
    client=TestClient(main.app,base_url='http://127.0.0.1:8000',headers={'X-LeadDesk':'local'})
    t=ds(['Company','Contact'],[['A','old'],['B','old']])
    t['rows'][0]['tracking']['contacted']=True
    s=ds(['Business','Correct contact'],[['A','new'],['C','new']])
    main.save(t);main.save(s)
    config=dict(target=t['id'],source=s['id'],targetKeys=[t['columns'][0]['id']],sourceKeys=[s['columns'][0]['id']],mappings=[dict(source=s['columns'][1]['id'],target=t['columns'][1]['id'])],append=True)
    p=client.post('/api/merge/preview',json=config).json()
    assert p['counts']['matches']==1 and p['counts']['unmatchedSource']==1
    edited=client.post('/api/merge/apply',json={'id':p['id'],'approved':[c['id'] for c in p['changes']]}).json()
    assert len(edited['rows'])==3 and edited['rows'][0]['tracking']['contacted']
    assert edited['rows'][0]['id']==t['rows'][0]['id']
    assert edited['rows'][0]['cells'][t['columns'][1]['id']]=='new'
    undone=client.post('/api/datasets/'+t['id']+'/undo',json={}).json()
    assert len(undone['rows'])==2 and undone['rows'][0]['cells'][t['columns'][1]['id']]=='old'
    backup=client.get('/api/backup')
    assert backup.status_code==200 and backup.content.startswith(b'SQLite format 3')
    client.delete('/api/datasets/'+t['id'])
    assert client.get('/api/datasets/'+t['id']).status_code==404
    assert client.post('/api/restore',files={'file':('backup.sqlite3',backup.content)}).status_code==200
    assert client.get('/api/datasets/'+t['id']).json()['rows'][0]['tracking']['contacted']

def test_separate_application_preserved():
    u=generate('hello@example.com','Subject','Body')
    t=ds(['Business','Draft','Research URL','Official application'],[['A','', 'https://example.com/research','https://example.com/apply'],['B','', 'https://example.com/research','']])
    s=ds(['Company','New draft'],[['A',u],['B',u]])
    plan=merge_plan(t,s,dict(targetKeys=[t['columns'][0]['id']],sourceKeys=[s['columns'][0]['id']],mappings=[dict(source=s['columns'][1]['id'],target=t['columns'][1]['id'])],preset=True))
    assert plan['counts']['preserved']==1 and plan['counts']['updates']==1

def test_large_dataset():
    d=ds(['Any heading','Rank','Arbitrary'],[[f'Business {i}',i,'Norge'] for i in range(10000)])
    assert len(d['rows'])==10000 and len({r['id'] for r in d['rows']})==10000
    assert d['columns'][1]['type']=='number'

def test_export_preserves_message_with_embedded_links():
    message='Hei Æ!\nSee https://example.com/first and https://example.com/second\nTakk!'
    d=ds(['Message','Message','Message (2)'],[[message,'label','Other']])
    assert len({c['name'] for c in d['columns']})==3
    ids={d['rows'][0]['id']}; cols={c['id'] for c in d['columns']}
    data=export_data(d,ids,cols)
    assert list(csv.reader(io.StringIO(data.decode('utf-8-sig'))))[1][0]==message
    w=load_workbook(io.BytesIO(export_data(d,ids,cols,fmt='xlsx')))
    assert w.active['A2'].value==message

def test_csv_preamble_and_multiline_unicode():
    raw='Title\nNotes, about outreach\n\nCompany;Contact;Message\nA;hello@example.com;"Hei, Åse\nTakk!"\nB;test@example.com;"Hei, Øyvind\nGod dag"'
    # Decode literal separators into a CSV with actual line breaks.
    rows,w=read_file(raw.encode('utf-8-sig'),'lead.csv')['CSV']
    d=dataset('lead.csv','CSV',rows,warnings=w)
    assert d['header']==4 and len(d['rows'])==2
    assert d['rows'][0]['cells'][d['columns'][2]['id']]=='Hei, Åse\nTakk!'

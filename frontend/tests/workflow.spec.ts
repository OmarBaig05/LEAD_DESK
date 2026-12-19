import { test, expect } from '@playwright/test'

test('import, drag select, sort, filter, preview and open links, merge and undo',async({page})=>{
 await page.goto('/')
 await page.getByRole('button',{name:'Choose file'}).click()
 await page.locator('input[type=file]').setInputFiles({name:'target.csv',mimeType:'text/csv',buffer:Buffer.from('Company,Country,Priority,Contact\nAlpha,Norway,5,https://example.com/a\nBeta,Sweden,4,https://example.com/b\nGamma,Norway,3,https://example.com/c\nDelta,UK,1,')})
 await expect(page.getByText('4 rows · 4 columns')).toBeVisible()
 await page.getByRole('button',{name:'Import selected sheets'}).click()
 await expect(page.getByRole('heading',{name:'target'})).toBeVisible()
 const first=page.locator('td[data-check]').nth(0),third=page.locator('td[data-check]').nth(2)
 const a=(await first.boundingBox())!,b=(await third.boundingBox())!
 await page.mouse.move(a.x+a.width/2,a.y+a.height/2)
 await page.mouse.down()
 await page.mouse.move(b.x+b.width/2,b.y+b.height/2,{steps:15})
 await page.mouse.up()
 await expect(page.locator('footer')).toContainText('3 selected')
 await page.locator('.th-inner').filter({hasText:'Company'}).click()
 await expect(page.locator('footer')).toContainText('3 selected')
 await page.getByRole('button',{name:'Filters',exact:true}).click()
 await page.locator('.filters select').nth(0).selectOption({label:'Country'})
 await page.locator('.filters select').nth(1).selectOption('equals')
 await page.locator('.filters input').fill('Norway')
 await page.getByRole('button',{name:'Add filter'}).click()
 await expect(page.locator('footer')).toContainText('2 filtered')
 await expect(page.getByText('Include 1 hidden')).toBeVisible()
 await page.getByRole('button',{name:'Open Links'}).click()
 await expect(page.locator('.counts')).toContainText('valid')
 page.on('dialog',dialog=>dialog.accept())
 await page.getByRole('button',{name:'Confirm & open'}).click()
 await expect(page.getByText(/2 browser launch requests/)).toBeVisible({timeout:10000})
 await page.locator('.modal-head button').click()
 await page.getByRole('button',{name:'Import',exact:true}).click()
 await page.locator('input[type=file]').setInputFiles({name:'source.csv',mimeType:'text/csv',buffer:Buffer.from('Business Name,Replacement\nAlpha,https://example.com/new\nBeta,https://example.com/new-b')})
 await page.getByRole('button',{name:'Import selected sheets'}).click()
 await expect(page.getByRole('heading',{name:'source'})).toBeVisible()
 await page.locator('.dataset').filter({hasText:'target'}).click()
 await page.getByRole('button',{name:'Merge / Update'}).click()
 await page.getByLabel('Source dataset').selectOption({label:'source'})
 const dlg=page.locator('.modal')
 await dlg.locator('.form-grid').nth(0).locator('select').nth(0).selectOption({label:'Company'})
 await dlg.locator('.form-grid').nth(0).locator('select').nth(1).selectOption({label:'Business Name'})
 await dlg.locator('.form-grid').nth(1).locator('select').nth(0).selectOption({label:'Replacement'})
 await dlg.locator('.form-grid').nth(1).locator('select').nth(1).selectOption({label:'Contact'})
 await page.getByRole('button',{name:'Preview changes'}).click()
 await expect(dlg.getByText('Exact match',{exact:true})).toHaveCount(2)
 await page.getByRole('button',{name:'Apply approved changes'}).click()
 await expect(page.getByText('Merge applied')).toBeVisible()
 await page.getByRole('button',{name:'Undo',exact:true}).click()
 await expect(page.getByText('Undone')).toBeVisible()
})

test.afterAll(async({request})=>{await request.post('/api/test-shutdown',{headers:{'X-LeadDesk':'local'}}).catch(()=>{})})
test('large adaptive table with combined filters and stable selection',async({page})=>{
 await page.goto('/')
 await page.getByRole('button',{name:'Import',exact:true}).click()
 const rows=['Name,Region,Score,Date,Contact']
 for(let i=0;i<10000;i++)rows.push('Business '+i+','+(i%2?'Norway':'Sweden')+','+(i%5+1)+',2026-12-'+String(i%20+1).padStart(2,'0')+',https://example.com/'+i)
 await page.locator('input[type=file]').setInputFiles({name:'large.csv',mimeType:'text/csv',buffer:Buffer.from(rows.join('\n'))})
 await expect(page.getByText(/10000 rows/)).toBeVisible()
 await page.getByRole('button',{name:'Import selected sheets'}).click()
 await expect(page.getByRole('heading',{name:'large'})).toBeVisible()
 await expect(page.locator('.table-scroll tbody tr')).toHaveCount(100)
 await expect(page.locator('footer')).toContainText('10,000 total')
 await page.getByRole('button',{name:'Filters',exact:true}).click()
 const panel=page.locator('.filters')
 await panel.locator('select').nth(0).selectOption({label:'Region'})
 await panel.getByText('Norway',{exact:true}).click()
 await panel.getByRole('button',{name:'Add filter'}).click()
 await expect(page.locator('footer')).toContainText('5,000 filtered')
 await panel.locator('select').nth(0).selectOption({label:'Score'})
 await panel.locator('select').nth(1).selectOption('gte')
 await panel.locator('input[type=number]').fill('4')
 await panel.getByRole('button',{name:'Add filter'}).click()
 await expect(page.locator('footer')).toContainText('2,000 filtered')
 await panel.locator('select').nth(0).selectOption({label:'Date'})
 await panel.locator('input[type=date]').fill('2026-12-04')
 await panel.getByRole('button',{name:'Add filter'}).click()
 await expect(page.locator('footer')).toContainText('500 filtered')
 await panel.locator('select').nth(0).selectOption({label:'Contact'})
 await panel.locator('select').nth(1).selectOption('web')
 await panel.getByRole('button',{name:'Add filter'}).click()
 await page.getByPlaceholder('Search all columns').fill('Business 3')
 await expect(page.locator('footer')).not.toContainText('500 filtered')
 await page.getByRole('button',{name:'Select all filtered'}).click()
 await expect(page.locator('.table-scroll tbody tr.selected')).not.toHaveCount(0)
})

test('Contacted checkbox drag checks and unchecks records in one undoable save', async ({page}) => {
    await page.goto('/')
    await page.getByRole('button', {name:'Import', exact:true}).click()
    const rows = ['Company,Country', ...Array.from({length:60}, (_, i) => 'Prospect ' + i + ',Norway')]
    await page.locator('input[type=file]').setInputFiles({
        name:'contacted.csv', mimeType:'text/csv', buffer:Buffer.from(rows.join('\n'))
    })
    await page.getByRole('button', {name:'Import selected sheets'}).click()
    await expect(page.getByRole('heading', {name:'contacted'})).toBeVisible()

    const checks = page.getByRole('checkbox', {name:/Contacted row /})
    const first = (await checks.nth(0).boundingBox())!
    const third = (await checks.nth(2).boundingBox())!
    const middleX = first.x + first.width / 2
    const firstY = first.y + first.height / 2
    const thirdY = third.y + third.height / 2
    const save = () => page.waitForResponse(response =>
        response.request().method() === 'PUT' && response.url().includes('/api/datasets/') && response.ok()
    )

    // Crossing the same checkbox twice in one gesture keeps its original drag mode.
    await page.mouse.move(middleX, firstY)
    await page.mouse.down()
    await page.mouse.move(middleX, thirdY)
    await page.mouse.move(middleX, firstY)
    await expect(checks.nth(0)).toBeChecked()
    await expect(checks.nth(1)).toBeChecked()
    await expect(checks.nth(2)).toBeChecked()
    let saved = save()
    await page.mouse.up()
    await saved
    await expect(page.locator('footer')).toContainText('3 contacted')
    await expect(page.locator('footer')).toContainText('0 selected')

    // Starting a new gesture on a checked box clears every visited box.
    await page.mouse.move(middleX, firstY)
    await page.mouse.down()
    await page.mouse.move(middleX, thirdY, {steps:12})
    await expect(checks.nth(0)).not.toBeChecked()
    await expect(checks.nth(1)).not.toBeChecked()
    await expect(checks.nth(2)).not.toBeChecked()
    saved = save()
    await page.mouse.up()
    await saved
    await expect(page.locator('footer')).toContainText('0 contacted')

    await page.getByRole('button', {name:'Undo', exact:true}).click()
    await expect(page.locator('footer')).toContainText('3 contacted')
    await page.reload()
    await page.locator('.dataset').filter({hasText:'contacted'}).click()
    await expect(checks.nth(0)).toBeChecked()
    await expect(checks.nth(1)).toBeChecked()
    await expect(checks.nth(2)).toBeChecked()
    await expect(checks.nth(3)).not.toBeChecked()

    saved = save()
    await checks.nth(3).click()
    await saved
    await expect(checks.nth(3)).toBeChecked()
    await page.getByRole('button', {name:'Undo', exact:true}).click()
    await expect(checks.nth(3)).not.toBeChecked()

    // Auto-scroll while continuing across the Contacted column.
    const fourth = (await checks.nth(3).boundingBox())!
    const viewport = (await page.locator('.table-scroll').boundingBox())!
    const scrollX = fourth.x + fourth.width / 2
    await page.mouse.move(scrollX, fourth.y + fourth.height / 2)
    await page.mouse.down()
    await page.mouse.move(scrollX, viewport.y + viewport.height - 12, {steps:30})
    await expect.poll(() => page.locator('.table-scroll').evaluate(el => el.scrollTop)).toBeGreaterThan(0)
    saved = save()
    await page.mouse.up()
    await saved
    await expect.poll(() => page.locator('input[aria-label^="Contacted row "]:checked').count()).toBeGreaterThan(4)
    await page.getByRole('button', {name:'Undo', exact:true}).click()
    await expect(page.locator('footer')).toContainText('3 contacted')
})

test('reviews and schedules Gmail drafts for selected rows', async ({ page }) => {
    let scheduled: any = null
    let connected = false
    await page.route('**/api/mail/credentials', async route => {
        if (route.request().method() === 'POST') {
            expect(route.request().postDataJSON()).toEqual({
                account: 'sender@example.com', appPassword: 'abcd efgh ijkl mnop',
            })
            connected = true
        }
        await route.fulfill({ json: connected ? [{ account: 'sender@example.com', expiresAt: Date.now() / 1000 + 86400 }] : [] })
    })
    await page.route('**/api/mail/schedule', async route => {
        scheduled = route.request().postDataJSON()
        await route.fulfill({ json: { count: scheduled.drafts.length, batch: scheduled.requestId } })
    })
    await page.goto('/')
    await page.getByRole('button', { name: 'Import', exact: true }).click()
    const url = 'https://mail.google.com/mail/?view=cm&to=recipient%40example.com&su=Scheduled%20subject&body=Review%20this%20message'
    const other = 'https://mail.google.com/mail/?view=cm&to=excluded%40example.com&su=Excluded&body=No'
    await page.locator('input[type=file]').setInputFiles({
        name: 'schedule-fixture.csv', mimeType: 'text/csv',
        buffer: Buffer.from('Company,Gmail\nSelected,' + url + '\nExcluded,' + other),
    })
    await page.getByRole('button', { name: 'Import selected sheets' }).click()
    await expect(page.getByRole('heading', { name: 'schedule-fixture' })).toBeVisible()
    await page.locator('td[data-check]').first().click()
    await page.getByRole('button', { name: 'Open Links' }).click()
    await page.getByLabel('Link type').selectOption('gmail')
    await page.getByRole('button', { name: 'Schedule emails', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Schedule selected Gmail emails' })).toBeVisible()
    await page.getByLabel('Delivery method').selectOption('local')
    await expect(page.getByText('recipient@example.com', { exact: true })).toBeVisible()
    await expect(page.getByText('excluded@example.com', { exact: true })).toHaveCount(0)
    await page.getByLabel('Gmail sign-in address').fill('sender@example.com')
    await page.getByLabel('Send from address').fill('alias@example.com')
    await page.getByLabel('Google app password').fill('abcd efgh ijkl mnop')
    await page.getByRole('button', { name: 'Connect for 24 hours' }).click()
    await expect(page.getByText(/Connected until/)).toBeVisible()
    await page.getByLabel(/I approve sending these exact emails/).check()
    await page.getByRole('button', { name: 'Schedule 1 email' }).click()
    await expect(page.getByText('1 email scheduled')).toBeVisible()
    expect(scheduled.sender).toBe('alias@example.com')
    expect(scheduled.drafts).toHaveLength(1)
    expect(scheduled.drafts[0].to).toEqual(['recipient@example.com'])
    await page.getByRole('button', { name: 'Scheduled emails', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Scheduled emails' })).toBeVisible()
})

test('native Gmail delivery choice registers selected draft and reports Gmail confirmation', async ({ page }) => {
    let submitted: any = null
    let sessionOpened = false
    await page.route('**/api/mail/native/session', async route => {
        if (route.request().method() === 'POST') sessionOpened = true
        await route.fulfill({ json: { active: sessionOpened, expiresAt: sessionOpened ? Date.now() / 1000 + 86400 : null, loginOpen: false, busy: false } })
    })
    await page.route('**/api/mail/native/schedule', async route => {
        submitted = route.request().postDataJSON()
        await route.fulfill({ json: { batch: submitted.requestId, count: submitted.drafts.length } })
    })
    await page.route('**/api/mail/queue', async route => {
        await route.fulfill({ json: submitted ? [{
            id: 'native-item-1', batch: submitted.requestId, dataset_name: 'native-schedule',
            account: submitted.account, sender: submitted.sender, due: Date.parse(submitted.due) / 1000,
            status: 'gmail-scheduled', detail: 'Gmail confirmed Schedule send.',
            to: submitted.drafts[0].to, cc: [], bcc: [], subject: submitted.drafts[0].subject,
        }] : [] })
    })
    await page.goto('/')
    await page.getByRole('button', { name: 'Import', exact: true }).click()
    const url = 'https://mail.google.com/mail/?view=cm&to=recipient%40example.com&su=Native%20subject&body=Registered%20message'
    await page.locator('input[type=file]').setInputFiles({
        name: 'native-schedule.csv', mimeType: 'text/csv', buffer: Buffer.from('Company,Gmail\nSelected,' + url),
    })
    await page.getByRole('button', { name: 'Import selected sheets' }).click()
    await expect(page.getByRole('heading', { name: 'native-schedule' })).toBeVisible()
    await page.locator('td[data-check]').first().click()
    await page.getByRole('button', { name: 'Open Links' }).click()
    await page.getByLabel('Link type').selectOption('gmail')
    await page.getByRole('button', { name: 'Schedule emails', exact: true }).click()
    await expect(page.getByLabel('Delivery method')).toHaveValue('native')
    await page.getByLabel('Gmail sign-in address').fill('sender@example.com')
    await page.getByLabel('Send from address').fill('alias@example.com')
    await expect(page.getByLabel('Google app password')).toHaveCount(0)
    await page.getByRole('button', { name: 'Open Gmail sign-in window', exact: true }).click()
    await expect(page.getByText(/Browser session available until/)).toBeVisible()
    await page.getByLabel(/Send date and time/).fill('2000-01-01T12:00')
    await page.getByLabel(/I approve sending these exact emails/).check()
    await expect(page.getByText(/Choose a future send date and time/)).toBeVisible()
    await expect(page.getByRole('button', { name: 'Schedule 1 email in Gmail' })).toBeDisabled()
    const future = new Date(Date.now() + 3600_000)
    const futureLocal = new Date(future.getTime() - future.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
    await page.getByLabel(/Send date and time/).fill(futureLocal)
    await page.getByLabel(/I approve sending these exact emails/).check()
    await expect(page.getByRole('button', { name: 'Schedule 1 email in Gmail' })).toBeEnabled()
    await page.getByRole('button', { name: 'Schedule 1 email in Gmail' }).click()
    await expect(page.getByRole('heading', { name: 'Gmail registration progress' })).toBeVisible()
    await expect(page.getByText('1 of 1 emails confirmed in Gmail Scheduled.')).toBeVisible()
    expect(submitted.sender).toBe('alias@example.com')
    expect(submitted.drafts[0].to).toEqual(['recipient@example.com'])
    expect(submitted.appPassword).toBeUndefined()
    await expect(page.getByRole('link', { name: 'Open Gmail Scheduled' })).toHaveAttribute('href', /#scheduled$/)
})

test('retry stopped native registrations keeps confirmed and uncertain entries untouched', async ({ page }) => {
    const due = Date.now() / 1000 + 3600
    const batch = 'retry-fixture-native-batch'
    let retryRequest: any = null
    const items = [
        { id: 'confirmed', status: 'gmail-scheduled', subject: 'Already scheduled' },
        { id: 'uncertain', status: 'gmail-uncertain', subject: 'Check Gmail' },
        { id: 'stopped', status: 'gmail-failed', subject: 'Stopped registration' },
    ].map(item => ({
        ...item, batch, due, dataset_name: 'Retry fixture', sender: 'sender@example.com',
        account: 'sender@example.com', detail: '', to: ['recipient@example.com'], cc: [], bcc: [],
    }))
    await page.route('**/api/mail/queue', route => route.fulfill({ json: items }))
    await page.route('**/api/mail/native/queue/*/retry', async route => {
        retryRequest = route.request().postDataJSON()
        items[2].status = 'gmail-retrying'
        items[2].detail = 'Retrying in 5s (attempt 2/3).'
        await route.fulfill({ json: { count: 1, batch } })
    })
    await page.goto('/')
    await page.getByRole('button', { name: 'Scheduled emails', exact: true }).click()
    await page.getByText('Retry fixture · 3 emails', { exact: true }).click()
    await expect(page.getByText(/Retry 1 stopped registration/)).toBeVisible()
    page.on('dialog', dialog => dialog.accept())
    await page.getByRole('button', { name: 'Retry stopped registrations', exact: true }).click()
    await expect(page.getByText(/Retrying in 5s/)).toBeVisible()
    expect(retryRequest.confirm).toBe(true)
    expect(new Date(retryRequest.due).getTime()).toBeGreaterThan(Date.now())
    await expect(page.getByText('Already scheduled', { exact: true })).toBeVisible()
    await expect(page.getByText('Check Gmail', { exact: true })).toBeVisible()
})

test('the open dataset automatically displays a newly confirmed Contacted checkbox', async ({ page, request }) => {
    await page.goto('/')
    await page.getByRole('button', { name: 'Import', exact: true }).click()
    await page.locator('input[type=file]').setInputFiles({
        name: 'contact-sync-fixture.csv', mimeType: 'text/csv', buffer: Buffer.from('Company,Gmail\nFirst,hello@example.com\nSecond,other@example.com'),
    })
    await page.getByRole('button', { name: 'Import selected sheets' }).click()
    await expect(page.getByRole('heading', { name: 'contact-sync-fixture' })).toBeVisible()
    const datasets = await (await request.get('/api/datasets')).json()
    const entry = datasets.find((d: any) => d.name === 'contact-sync-fixture')
    const d = await (await request.get('/api/datasets/' + entry.id)).json()
    const first = page.getByRole('checkbox', { name: 'Contacted row ' + d.rows[0].id, exact: true })
    const second = page.getByRole('checkbox', { name: 'Contacted row ' + d.rows[1].id, exact: true })
    await expect(first).not.toBeChecked()
    await expect(second).not.toBeChecked()
    d.rows[0].tracking.contacted = true
    const saved = await request.put('/api/datasets/' + entry.id, { data: d, headers: { 'X-LeadDesk': 'local' } })
    expect(saved.ok()).toBe(true)
    await expect(first).toBeChecked({ timeout: 8000 })
    await expect(second).not.toBeChecked()
})

test('matching queued emails are identified and resolved without resending them', async ({ page }) => {
    const due = Date.now() / 1000 + 3600
    const matches = [
        { id: 'existing-scheduled', subject: 'Existing scheduled', to: ['first@example.com'], status: 'gmail-scheduled' },
        { id: 'existing-uncertain', subject: 'Existing uncertain', to: ['second@example.com'], status: 'gmail-uncertain' },
    ].map(item => ({
        ...item, batch: 'existing-match-batch', dataset_name: 'Previous import', due,
        account: 'sender@example.com', sender: 'sender@example.com', detail: '', cc: [], bcc: [],
    }))
    let submitted: any = null
    let resolved: any = null
    await page.route('**/api/mail/native/session', route => route.fulfill({
        json: { active: true, expiresAt: Date.now() / 1000 + 86400, loginOpen: false, busy: false },
    }))
    await page.route('**/api/mail/conflicts', route => {
        const request = route.request().postDataJSON()
        const conflicts = request.drafts.flatMap((draft: any, index: number) => {
            const found = matches.filter(item => item.subject === draft.subject)
            return found.length ? [{ index, matches: found, duplicateOf: null }] : []
        })
        return route.fulfill({ json: { conflicts } })
    })
    await page.route('**/api/mail/queue/items/*/resolve', async route => {
        resolved = route.request().postDataJSON()
        matches[1].status = 'gmail-scheduled'
        await route.fulfill({ json: matches[1] })
    })
    await page.route('**/api/mail/native/schedule', async route => {
        submitted = route.request().postDataJSON()
        await route.fulfill({ json: { batch: 'new-conflict-test-batch', count: submitted.drafts.length } })
    })
    await page.route('**/api/mail/queue', route => route.fulfill({ json: submitted ? [{
        id: 'new-confirmed', batch: 'new-conflict-test-batch', dataset_name: 'Conflict fixture',
        status: 'gmail-scheduled', due, account: 'sender@example.com', sender: 'sender@example.com',
        detail: 'Gmail confirmed Schedule send.', to: ['third@example.com'], cc: [], bcc: [], subject: 'New draft',
    }] : [] }))

    await page.goto('/')
    await page.getByRole('button', { name: 'Import', exact: true }).click()
    const makeLink = (recipient: string, subject: string) => 'https://mail.google.com/mail/?view=cm&to=' +
        encodeURIComponent(recipient) + '&su=' + encodeURIComponent(subject) + '&body=Body'
    const csv = 'Company,Gmail\nFirst,' + makeLink('first@example.com', 'Existing scheduled') +
        '\nSecond,' + makeLink('second@example.com', 'Existing uncertain') +
        '\nThird,' + makeLink('third@example.com', 'New draft')
    await page.locator('input[type=file]').setInputFiles({ name: 'Conflict fixture.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) })
    await page.getByRole('button', { name: 'Import selected sheets' }).click()
    await expect(page.getByRole('heading', { name: 'Conflict fixture' })).toBeVisible()
    await page.getByLabel('Select current page').check()
    await page.getByRole('button', { name: 'Open Links' }).click()
    await page.getByLabel('Link type').selectOption('gmail')
    await page.getByRole('button', { name: 'Schedule emails', exact: true }).click()
    await page.getByLabel('Gmail sign-in address').fill('sender@example.com')
    const conflictPanel = page.getByRole('region', { name: 'Matching queued emails' })
    await expect(conflictPanel.getByText('2 matching emails', { exact: true })).toBeVisible()
    await expect(conflictPanel.getByText('first@example.com', { exact: true })).toBeVisible()
    await expect(conflictPanel.getByText('Existing uncertain', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Schedule 3 emails in Gmail' })).toBeDisabled()

    page.on('dialog', dialog => dialog.accept())
    await conflictPanel.getByRole('button', { name: 'Confirm scheduled in Gmail', exact: true }).click()
    expect(resolved).toEqual({ action: 'confirm-gmail-scheduled', expectedStatus: 'gmail-uncertain', confirm: true })
    await expect(conflictPanel.getByText('1 matching email', { exact: true })).toBeVisible()
    await conflictPanel.getByRole('button', { name: 'Remove from this batch', exact: true }).click()
    await expect(conflictPanel).toHaveCount(0)
    await expect(page.getByText('2 removed from this batch')).toBeVisible()
    await page.getByLabel(/I approve sending these exact emails/).check()
    await page.getByRole('button', { name: 'Schedule 1 email in Gmail' }).click()
    await expect(page.getByText('1 of 1 emails confirmed in Gmail Scheduled.')).toBeVisible()
    expect(submitted.drafts.map((draft: any) => draft.to[0])).toEqual(['third@example.com'])
})

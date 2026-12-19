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
    await page.getByLabel(/I approve sending these exact emails/).check()
    await page.getByRole('button', { name: 'Schedule 1 email in Gmail' }).click()
    await expect(page.getByRole('heading', { name: 'Gmail registration progress' })).toBeVisible()
    await expect(page.getByText('1 of 1 emails confirmed in Gmail Scheduled.')).toBeVisible()
    expect(submitted.sender).toBe('alias@example.com')
    expect(submitted.drafts[0].to).toEqual(['recipient@example.com'])
    expect(submitted.appPassword).toBeUndefined()
    await expect(page.getByRole('link', { name: 'Open Gmail Scheduled' })).toHaveAttribute('href', /#scheduled$/)
})

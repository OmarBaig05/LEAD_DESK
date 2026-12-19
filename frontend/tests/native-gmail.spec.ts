import { test, expect } from '@playwright/test';
// The browser worker uses the same functions for Gmail and this isolated UI fixture.
import { registerDraft } from '../native-gmail.mjs';

const fixture = `<!doctype html>
<html><body>
<button aria-label="Google Account: Test user (sender@example.com)">Account</button>
<button id="compose-button">Compose</button>
<div role="dialog" id="compose" aria-label="New Message" hidden>
<select name="from"><option value="sender@example.com">sender@example.com</option><option value="alias@example.com">alias@example.com</option></select>
<div id="to"><input aria-label="To recipients"></div>
<button type="button" id="cc-toggle">Cc</button><div id="cc" hidden><input aria-label="Cc recipients"></div>
<button type="button" id="bcc-toggle">Bcc</button><div id="bcc" hidden><input aria-label="Bcc recipients"></div>
<input name="subjectbox" aria-label="Subject">
<div role="textbox" contenteditable="true" aria-label="Message Body">Default signature</div>
<button id="immediate-send">Send</button><button aria-label="More send options" id="more">More options</button><button id="discard" aria-label="Discard draft">Discard</button>
</div>
<div role="menu" id="menu" hidden><button role="menuitem" id="schedule-menu">Schedule send</button></div>
<div role="dialog" id="presets" aria-label="Schedule send" hidden><button id="pick">Pick date &amp; time</button></div>
<div role="dialog" id="picker" aria-label="Pick date &amp; time" hidden>
<label>Date<input type="date" id="date"></label><label>Time<input type="time" id="time"></label>
<button id="confirm">Schedule send</button><button id="cancel-picker">Cancel</button>
</div>
<div id="toast" role="alert" hidden></div>
<script>
const get = id => document.getElementById(id);
window.registrations = [];
window.immediateSends = 0;
window.discards = 0;
get('compose-button').onclick = () => { get('compose').hidden = false; };
get('cc-toggle').onclick = () => { get('cc').hidden = false; };
get('bcc-toggle').onclick = () => { get('bcc').hidden = false; };
for (const field of ['to','cc','bcc']) {
  const row = get(field);
  const input = row.querySelector('input');
  input.onkeydown = e => {
    if(e.key === 'Enter') {
      e.preventDefault();
      const chip = document.createElement('span');
      chip.dataset.hovercardId = input.value;
      chip.textContent = input.value;
      row.insertBefore(chip, input);
      input.value = '';
    }
  }
}
get('immediate-send').onclick = () => window.immediateSends++;
get('cancel-picker').onclick = () => { get('picker').hidden = true; };
get('discard').onclick = () => { window.discards++; get('compose').hidden = true; };
get('more').onclick = () => { get('menu').hidden = false; };
get('schedule-menu').onclick = () => { get('menu').hidden = true; get('presets').hidden = false; };
get('pick').onclick = () => { get('presets').hidden = true; get('picker').hidden = false; };
get('confirm').onclick = () => {
  const read = field => [...get(field).querySelectorAll('[data-hovercard-id]')].map(e=>e.dataset.hovercardId);
  window.registrations.push({
    sender: document.querySelector('select[name=from]').value,
    to: read('to'), cc: read('cc'), bcc: read('bcc'),
    subject: document.querySelector('input[name=subjectbox]').value,
    bodyHtml: document.querySelector('[aria-label="Message Body"]').innerHTML,
    date: get('date').value, time: get('time').value,
  });
  get('picker').hidden = true;
  get('compose').hidden = true;
  get('toast').textContent = 'Send scheduled for the requested time';
  get('toast').hidden = false;
};
</script></body></html>`;

test('native Gmail automation registers exact recipient groups, sender, text and date without immediate send', async ({ page }) => {
    await page.route('https://mail.google.com/**', route => route.fulfill({ contentType: 'text/html', body: fixture }));
    await page.goto('https://mail.google.com/mail/');
    const draft = {
        to: ['recipient@example.com', 'second@example.com'],
        cc: ['copy@example.com'],
        bcc: ['hidden@example.com'],
        subject: 'Native schedule test',
        body: 'First line\n\nSecond line',
    };
    const config = { account: 'sender@example.com', sender: 'alias@example.com', due: '2090-08-12T13:15:00.000Z', timezone: 'Asia/Karachi' };
    const result = await registerDraft(page, draft, config);
    expect(result).toEqual({ status: 'scheduled', detail: 'Gmail confirmed Schedule send.' });
    const events = await page.evaluate(() => ({ registered: (window as any).registrations, immediate: (window as any).immediateSends }));
    expect(events.immediate).toBe(0);
    expect(events.registered).toEqual([{
        to: draft.to, cc: draft.cc, bcc: draft.bcc, subject: draft.subject,
        bodyHtml: 'First line<div><br></div><div>Second line</div>',
        sender: config.sender, date: '2090-08-12', time: '18:15',
    }]);
});

test('native Gmail automation refuses an unexpected signed-in account before composing', async ({ page }) => {
    await page.route('https://mail.google.com/**', route => route.fulfill({ contentType: 'text/html', body: fixture }));
    await page.goto('https://mail.google.com/mail/');
    const result = await registerDraft(page, { to: ['recipient@example.com'], cc: [], bcc: [], subject: 'Test', body: 'Test' },
        { account: 'different@example.com', sender: 'different@example.com', due: '2090-08-12T13:15:00.000Z', timezone: 'UTC' });
    expect(result.status).toBe('failed');
    expect(result.detail).toContain('different account');
    expect(await page.locator('#compose').isVisible()).toBe(false);
    expect(await page.evaluate(() => (window as any).immediateSends)).toBe(0);
});

test('native scheduling waits for Gmail-style custom text controls after the preset dialog transition', async ({ page }) => {
    const delayed = fixture
        .replace('<label>Date<input type="date" id="date"></label><label>Time<input type="time" id="time"></label>', '<div id="custom-fields"></div>')
        .replace("get('presets').hidden = true; get('picker').hidden = false;", `
            setTimeout(() => {
                get('presets').hidden = true;
                get('picker').hidden = false;
                setTimeout(() => {
                    get('custom-fields').innerHTML = '<input type="text" id="c8" value="Dec 19, 2026"><input type="text" id="c9" value="6:13 PM">';
                }, 350);
            }, 300);
        `)
        .replace("date: get('date').value, time: get('time').value", "date: get('c8').value, time: get('c9').value");
    await page.route('https://mail.google.com/**', route => route.fulfill({ contentType: 'text/html', body: delayed }));
    await page.goto('https://mail.google.com/mail/');
    const result = await registerDraft(page, {
        to: ['recipient@example.com'], cc: [], bcc: [], subject: 'Test', body: 'Test',
    }, {
        account: 'sender@example.com', sender: 'sender@example.com',
        due: '2090-08-12T10:05:00.000Z', timezone: 'Asia/Karachi',
    });
    expect(result.status).toBe('scheduled');
    const events = await page.evaluate(() => ({ registered: (window as any).registrations, immediate: (window as any).immediateSends }));
    expect(events.immediate).toBe(0);
    expect(events.registered).toHaveLength(1);
    expect(events.registered[0].date).toBe('Aug 12, 2090');
    expect(events.registered[0].time.replace(/\s+/g, ' ')).toBe('3:05 PM');
});

test('a failed date verification discards only the incomplete attempt and remains retryable', async ({ page }) => {
    const wrongTime = fixture.replace("get('confirm').onclick = () => {", "get('time').oninput = () => { get('time').value = '00:00'; }; get('confirm').onclick = () => {");
    await page.route('https://mail.google.com/**', route => route.fulfill({ contentType: 'text/html', body: wrongTime }));
    await page.goto('https://mail.google.com/mail/');
    const result = await registerDraft(page, {
        to: ['recipient@example.com'], cc: [], bcc: [], subject: 'Test', body: 'Test',
    }, {
        account: 'sender@example.com', sender: 'sender@example.com',
        due: '2090-08-12T10:05:00.000Z', timezone: 'Asia/Karachi',
    });
    expect(result.status).toBe('failed');
    expect(result.retryable).toBe(true);
    const events = await page.evaluate(() => ({
        registered: (window as any).registrations, immediate: (window as any).immediateSends,
        discards: (window as any).discards,
    }));
    expect(events).toEqual({ registered: [], immediate: 0, discards: 1 });
});

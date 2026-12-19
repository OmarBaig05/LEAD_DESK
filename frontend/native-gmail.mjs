import { chromium } from 'playwright';
import readline from 'node:readline';
import { pathToFileURL } from 'node:url';

const TIMEOUT = 15_000;
const EMAIL = /[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const emails = value => (value?.match(EMAIL) || []).map(address => address.toLowerCase());

class GmailUiError extends Error {
    constructor(message, retryable = true) {
        super(message);
        this.retryable = retryable;
    }
}

async function visible(candidates, description, timeout = TIMEOUT) {
    const deadline = Date.now() + timeout;
    do {
        for (const candidate of candidates) {
            const matches = candidate.filter({ visible: true });
            const count = await matches.count();
            if (count === 1) return matches;
            if (count > 1) throw new GmailUiError('Gmail showed multiple ' + description + ' controls. Check the browser.');
        }
        await new Promise(resolve => setTimeout(resolve, 150));
    } while (Date.now() < deadline);
    throw new GmailUiError('Could not find Gmail ' + description + '. Confirm Gmail is signed in and uses English.');
}

async function optional(candidates) {
    for (const candidate of candidates) {
        const matches = candidate.filter({ visible: true });
        const count = await matches.count();
        if (count === 1) return matches;
        if (count > 1) throw new GmailUiError('Gmail showed multiple matching controls.');
    }
    return null;
}

async function verifyAccount(page, account) {
    if (new URL(page.url()).hostname !== 'mail.google.com') {
        throw new GmailUiError('Sign into the isolated Gmail window and close that window before scheduling.', false);
    }
    const avatar = await visible([
        page.locator('[aria-label^="Google Account:"]'),
        page.locator('a[aria-label*="Google Account"]'),
        page.locator('button[aria-label*="Google Account"]'),
    ], 'account indicator');
    const label = (await avatar.getAttribute('aria-label') || '') + ' ' + (await avatar.getAttribute('title') || '');
    if (!emails(label).includes(account.toLowerCase())) {
        throw new GmailUiError('Gmail is signed into a different account. Return to the sign-in window and select the requested address.', false);
    }
}

const recipientInput = (compose, field) => [
    compose.locator('input[aria-label="' + field + ' recipients"]'),
    compose.locator('input[name="' + field.toLowerCase() + '"]'),
    compose.getByRole('combobox', { name: field + ' recipients', exact: true }),
];

async function recipientChips(input) {
    return input.evaluate(element => {
        const fieldSelector = 'input[aria-label$=" recipients"],input[name="to"],input[name="cc"],input[name="bcc"]';
        let node = element.parentElement;
        while (node && node.getAttribute('role') !== 'dialog') {
            if ([...node.querySelectorAll(fieldSelector)].filter(field => field.getBoundingClientRect().height > 0).length > 1) break;
            const addresses = new Set();
            for (const chip of node.querySelectorAll('[data-hovercard-id],[email],[data-email]')) {
                if (chip === element || chip.tagName === 'INPUT') continue;
                for (const attr of ['data-hovercard-id','email','data-email']) {
                    const value = chip.getAttribute(attr);
                    if (value && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(value))
                        addresses.add(value.toLowerCase());
                }
            }
            if (addresses.size) return [...addresses].sort();
            node = node.parentElement;
        }
        return [];
    });
}

async function fillRecipients(compose, field, addresses) {
    if (!addresses.length) return;
    let input = await optional(recipientInput(compose, field));
    if (!input && field !== 'To') {
        const reveal = await visible([
            compose.getByRole('button', { name: field, exact: true }),
            compose.locator('[aria-label="Add ' + field + ' recipients"]'),
            compose.getByText(field, { exact: true }),
        ], field + ' field toggle');
        await reveal.click();
    }
    input ||= await visible(recipientInput(compose, field), field + ' recipient field');
    if ((await recipientChips(input)).length) {
        throw new GmailUiError('Gmail opened a compose window with existing recipients. Review the drafts before trying again.');
    }
    for (const address of addresses) {
        await input.fill(address);
        await input.press('Enter');
        const deadline = Date.now() + 3000;
        while (Date.now() < deadline && !(await recipientChips(input)).includes(address.toLowerCase())) {
            await new Promise(resolve => setTimeout(resolve, 100));
        }
    }
    const expected = [...new Set(addresses.map(address => address.toLowerCase()))].sort();
    if (JSON.stringify(await recipientChips(input)) !== JSON.stringify(expected)) {
        throw new GmailUiError('Could not verify the exact ' + field + ' recipients in Gmail.');
    }
}

async function chooseSender(page, compose, account, sender) {
    let picker = await optional([
        compose.locator('select[name="from"]'),
        compose.locator('[role="listbox"][name="from"]'),
        compose.locator('[role="listbox"][aria-label^="From" i]'),
        compose.locator('[role="button"][aria-label="From"]'),
        compose.locator('[aria-label="From"][aria-haspopup]'),
        compose.locator('[data-tooltip="From"]'),
    ]);
    const hidden = compose.locator('input[name="from"]');
    async function currentSender() {
        if (await hidden.count() === 1) {
            const match = emails(await hidden.inputValue());
            if (match.length === 1) return match[0];
        }
        if (picker) {
            const selected = await picker.evaluate(element => element.value || '');
            const selectedEmails = emails(selected);
            if (selectedEmails.length === 1) return selectedEmails[0];
            const value = await picker.evaluate(element => [
                element.innerText || '',
                element.getAttribute('aria-label') || '', element.getAttribute('title') || '',
                element.getAttribute('email') || '',
            ].join(' '));
            const match = emails(value);
            if (match.length && new Set(match).size === 1) return match[0];
        }
        return null;
    }
    let selected = await currentSender();
    if (selected === sender.toLowerCase()) return;
    if (!picker && selected) {
        picker = await optional([
            compose.locator('[role="listbox"],[role="button"][aria-haspopup="listbox"]').filter({ hasText: selected }),
            compose.getByText(selected, { exact: true }),
        ]);
    }
    if (!picker) {
        if (!selected && sender.toLowerCase() === account.toLowerCase()) {
            // Gmail presents a From chooser when multiple sending identities are configured.
            const fromLabel = await optional([compose.getByText('From', { exact: true })]);
            if (!fromLabel) return;
        }
        throw new GmailUiError('Gmail did not expose a verifiable From chooser. Verify the desired sender in Gmail Send mail as settings.');
    }
    if (await picker.evaluate(el => el.tagName === 'SELECT')) {
        await picker.selectOption({ value: sender });
    } else {
        await picker.click();
        const safeAddress = sender.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const pattern = new RegExp('(?:^|[\\s<(])' + safeAddress + '(?:$|[\\s>)])', 'i');
        const option = await visible([
            page.getByRole('option', { name: pattern }),
            page.getByRole('menuitem', { name: pattern }),
            page.locator('[role="listbox"] [role="option"]').filter({ hasText: pattern }),
        ], 'verified From address');
        await option.click();
    }
    const deadline = Date.now() + 3000;
    do {
        selected = await currentSender();
        if (selected === sender.toLowerCase()) return;
        await new Promise(resolve => setTimeout(resolve, 100));
    } while (Date.now() < deadline);
    if (selected !== sender.toLowerCase()) {
        throw new GmailUiError('Gmail did not confirm the selected From address.');
    }
}

function dateParts(due, timezone) {
    const date = new Date(due);
    const fields = new Intl.DateTimeFormat('en-US', {
        timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(date);
    const part = key => fields.find(field => field.type === key).value;
    const yyyy = part('year'), mm = part('month'), dd = part('day'), hh = part('hour'), min = part('minute');
    return {
        date: yyyy + '-' + mm + '-' + dd,
        time: hh + ':' + min,
        dateText: new Intl.DateTimeFormat('en-US', {
            timeZone: timezone, month: 'short', day: 'numeric', year: 'numeric',
        }).format(date),
        timeText: new Intl.DateTimeFormat('en-US', {
            timeZone: timezone, hour: 'numeric', minute: '2-digit', hour12: true,
        }).format(date),
    };
}

function normalizeDate(value) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
}

function normalizeTime(value) {
    const match = value.trim().match(/^(\d{1,2}):(\d{2})\s*(AM|PM)?$/i);
    if (!match) return '';
    let hour = Number(match[1]);
    if (match[3]) {
        if (hour < 1 || hour > 12) return '';
        hour = hour % 12 + (match[3].toUpperCase() === 'PM' ? 12 : 0);
    }
    if (hour > 23 || Number(match[2]) > 59) return '';
    return String(hour).padStart(2, '0') + ':' + match[2];
}

async function scheduleControls(page, compose, due, timezone) {
    const toast = page.getByText(/^(Send scheduled|Message scheduled)(?: for .*)?$/i).filter({ visible: true });
    if (await toast.count()) await toast.first().waitFor({ state: 'hidden', timeout: 15_000 });
    const options = await visible([
        compose.getByRole('button', { name: 'More send options', exact: true }),
        compose.locator('[aria-label="More send options"]'),
        compose.locator('[data-tooltip="More send options"]'),
    ], 'More send options');
    await options.click();
    const schedule = await visible([
        page.getByRole('menuitem', { name: 'Schedule send', exact: true }),
        page.getByRole('button', { name: 'Schedule send', exact: true }),
        page.getByText('Schedule send', { exact: true }),
    ], 'Schedule send menu item');
    await schedule.click();
    const presets = await optional([page.getByRole('dialog', { name: 'Schedule send', exact: true })]);
    if (presets) {
        const display = await presets.innerText();
        const offsetPattern = /(?:GMT|UTC)\s*([+-])\s*(\d{1,2})(?::?(\d{2}))?/i;
        const toMinutes = match => match ? (match[1] === '-' ? -1 : 1) *
            (Number(match[2]) * 60 + Number(match[3] || 0)) : 0;
        const shownOffset = display.match(offsetPattern);
        if (shownOffset) {
            const requested = new Intl.DateTimeFormat('en-US', { timeZone: timezone, timeZoneName: 'shortOffset' })
                .formatToParts(new Date(due)).find(part => part.type === 'timeZoneName')?.value || '';
            if (toMinutes(shownOffset) !== toMinutes(requested.match(offsetPattern))) {
                throw new GmailUiError('Gmail shows a different scheduling time zone. Review your Gmail time zone and retry.', false);
            }
        }
    }
    const pick = await visible([
        page.getByRole('button', { name: 'Pick date & time', exact: true }),
        page.getByText('Pick date & time', { exact: true }),
        page.getByText('Pick date and time', { exact: true }),
    ], 'Pick date & time');
    await pick.click();

    // Gmail animates from the preset menu into a different dialog. Do not
    // mistake the outgoing preset menu's Pick date & time item for its title.
    const dialog = await visible([
        page.getByRole('dialog', { name: 'Pick date & time', exact: true }),
        page.getByRole('dialog').filter({
            has: page.locator('input#c8,input[aria-label="Date"],input[type=date]'),
        }),
    ], 'custom scheduling dialog');

    let dateInput, timeInput;
    const deadline = Date.now() + TIMEOUT;
    do {
        dateInput = await optional([
            dialog.locator('input#c8'),
            dialog.getByRole('textbox', { name: 'Date', exact: true }),
            dialog.getByLabel('Date', { exact: true }),
            dialog.locator('input[aria-label="Date" i],input[type=date],input[placeholder*="date" i]'),
        ]);
        timeInput = await optional([
            dialog.locator('input#c9'),
            dialog.getByRole('textbox', { name: 'Time', exact: true }),
            dialog.getByLabel('Time', { exact: true }),
            dialog.locator('input[aria-label="Time" i],input[type=time],input[placeholder*="time" i]'),
        ]);
        if (!dateInput || !timeInput) {
            const fields = dialog.locator('input[type="text"],input:not([type]),input[type=date],input[type=time]').filter({ visible: true });
            if (await fields.count() === 2) {
                for (const field of await fields.all()) {
                    const value = await field.inputValue();
                    if (!dateInput && normalizeDate(value) && !normalizeTime(value)) dateInput = field;
                    if (!timeInput && normalizeTime(value)) timeInput = field;
                }
            }
        }
        if (dateInput && timeInput) break;
        await new Promise(resolve => setTimeout(resolve, 150));
    } while (Date.now() < deadline);
    if (!dateInput || !timeInput) throw new GmailUiError('Could not safely identify the Gmail date and time fields.');
    const expected = dateParts(due, timezone);
    const type = await dateInput.getAttribute('type');
    const oldDate = await dateInput.inputValue();
    const dateText = type === 'date' || /^\d{4}-\d{2}-\d{2}$/.test(oldDate) ? expected.date :
        /^\d{1,2}\/\d{1,2}\/\d{4}$/.test(oldDate) ?
            expected.date.slice(5, 7) + '/' + expected.date.slice(8) + '/' + expected.date.slice(0, 4) : expected.dateText;
    const oldTime = await timeInput.inputValue();
    const timeText = await timeInput.getAttribute('type') === 'time' || /^\d{1,2}:\d{2}$/.test(oldTime) ?
        expected.time : expected.timeText;
    await dateInput.fill(dateText);
    await dateInput.press('Tab');
    await timeInput.fill(timeText);
    await timeInput.press('Tab');
    if (normalizeDate(await dateInput.inputValue()) !== expected.date ||
        normalizeTime(await timeInput.inputValue()) !== expected.time) {
        throw new GmailUiError('Gmail did not confirm the exact requested date and time. Review the open draft before retrying.');
    }
    const confirm = await visible([
        dialog.getByRole('button', { name: 'Schedule send', exact: true }),
        dialog.getByText('Schedule send', { exact: true }),
    ], 'final Schedule send button');
    return { confirm, toast };
}

// Chromium represents empty contenteditable lines with <div><br></div>.
// Read the logical lines rather than innerText's extra block-boundary newline.
async function readBody(body) {
    return body.evaluate(root => {
        function text(node) {
            if (node.nodeType === Node.TEXT_NODE) return node.nodeValue || '';
            if (!(node instanceof HTMLElement)) return '';
            if (node.tagName === 'BR') return '\n';
            if (node.childNodes.length === 1 && node.firstChild?.nodeName === 'BR' &&
                ['DIV', 'P'].includes(node.tagName)) return '';
            let result = '', seen = false, previousBlock = false;
            for (const child of node.childNodes) {
                const block = child instanceof HTMLElement && ['DIV', 'P'].includes(child.tagName);
                if (seen && (block || previousBlock)) result += '\n';
                result += text(child);
                seen = true;
                previousBlock = block;
            }
            return result;
        }
        return text(root);
    });
}

async function discardIncompleteAttempt(page, compose) {
    if (!compose) return;
    try {
        const custom = page.getByRole('dialog', { name: 'Pick date & time', exact: true }).filter({ visible: true });
        if (await custom.count() === 1) {
            await custom.getByRole('button', { name: 'Cancel', exact: true }).click({ timeout: 1500 });
        }
        const presets = page.getByRole('dialog', { name: 'Schedule send', exact: true }).filter({ visible: true });
        if (await presets.count() === 1) {
            await presets.getByRole('button', { name: 'Close dialog', exact: true }).click({ timeout: 1500 });
        }
        // Only discard the compose window created by this attempt. Never discard
        // a draft after the final schedule action may have been submitted.
        if (await compose.count() === 1 && await compose.isVisible()) {
            const discard = compose.getByRole('button', { name: /^Discard draft/ }).filter({ visible: true });
            if (await discard.count() === 1) await discard.click({ timeout: 1500 });
        }
    } catch {
        // The attempt's browser tab is closed by the caller even if Gmail changed.
    }
}

export async function registerDraft(page, draft, config) {
    let submitted = false;
    let compose;
    try {
        if (Date.parse(config.due) <= Date.now()) throw new GmailUiError('The selected send time has passed.', false);
        await verifyAccount(page, config.account);
        const composeButton = await visible([
            page.getByRole('button', { name: 'Compose', exact: true }),
            page.locator('[role="button"][gh="cm"]'),
        ], 'Compose button');
        await composeButton.click();
        compose = await visible([
            page.getByRole('dialog').filter({ has: page.locator('input[name="subjectbox"]') }),
        ], 'new compose window');
        await chooseSender(page, compose, config.account, config.sender);
        await fillRecipients(compose, 'To', draft.to);
        await fillRecipients(compose, 'Cc', draft.cc);
        await fillRecipients(compose, 'Bcc', draft.bcc);
        const subject = await visible([
            compose.locator('input[name="subjectbox"]'),
            compose.getByRole('textbox', { name: 'Subject', exact: true }),
        ], 'subject field');
        await subject.fill(draft.subject);
        const body = await visible([
            compose.locator('[contenteditable=true][aria-label="Message Body"]'),
            compose.getByRole('textbox', { name: 'Message Body', exact: true }),
        ], 'message body');
        await body.fill(draft.body);
        const normalize = value => value.replace(/\r\n/g, '\n');
        if (await subject.inputValue() !== draft.subject || normalize(await readBody(body)) !== normalize(draft.body)) {
            throw new GmailUiError('Gmail did not retain the exact reviewed message.');
        }
        const { confirm, toast } = await scheduleControls(page, compose, config.due, config.timezone);
        if (Date.parse(config.due) <= Date.now()) throw new GmailUiError('The selected send time has passed.', false);
        submitted = true;
        await confirm.click();
        await toast.first().waitFor({ state: 'visible', timeout: TIMEOUT });
        await compose.waitFor({ state: 'hidden', timeout: TIMEOUT });
        return { status: 'scheduled', detail: 'Gmail confirmed Schedule send.' };
    } catch (err) {
        if (submitted) return { status: 'uncertain', detail: 'Gmail did not confirm registration. Check Gmail Scheduled before retrying.' };
        await discardIncompleteAttempt(page, compose);
        return {
            status: 'failed',
            retryable: err instanceof GmailUiError ? err.retryable : true,
            detail: err instanceof GmailUiError ? err.message :
                'Could not complete Gmail registration. Check the Gmail browser, including any unscheduled draft.',
        };
    }
}

async function main() {
    const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
    let context, page, config, inboxUrl;
    const reply = result => process.stdout.write(JSON.stringify(result) + '\n');
    try {
        for await (const line of input) {
            try {
                const command = JSON.parse(line);
                if (command.action === 'init') {
                    config = command;
                    context = await chromium.launchPersistentContext(command.profile, {
                        channel: 'chrome', headless: false, locale: 'en-US', timezoneId: command.timezone,
                        args: ['--no-first-run', '--no-default-browser-check'],
                        timeout: 25_000,
                    });
                    page = context.pages()[0] || await context.newPage();
                    page.setDefaultTimeout(TIMEOUT);
                    const url = new URL('https://mail.google.com/mail/');
                    url.searchParams.set('authuser', config.account);
                    url.searchParams.set('hl', 'en');
                    inboxUrl = url.href;
                    await page.goto(inboxUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });
                    await verifyAccount(page, config.account);
                    reply({ status: 'ready' });
                } else if (command.action === 'schedule' && page) {
                    // A fresh tab for every attempt prevents a stopped compose or
                    // lingering confirmation toast from blocking subsequent rows.
                    let attemptPage;
                    let result;
                    try {
                        attemptPage = await context.newPage();
                        attemptPage.setDefaultTimeout(TIMEOUT);
                        await attemptPage.goto(inboxUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });
                        result = await registerDraft(attemptPage, command.draft, config);
                    } catch {
                        result = { status: 'failed', retryable: true, restart: true,
                            detail: 'Could not open a fresh Gmail browser tab.' };
                    } finally {
                        await attemptPage?.close().catch(() => {});
                    }
                    reply(result);
                } else {
                    reply({ status: 'failed', detail: 'The Gmail browser session is unavailable.' });
                }
            } catch (err) {
                reply({
                    status: 'failed',
                    retryable: err instanceof GmailUiError ? err.retryable : true,
                    detail: err instanceof GmailUiError ? err.message :
                        'Could not open Gmail. Close the isolated sign-in window, verify you are signed in, and try again.',
                });
            }
        }
    } finally {
        await context?.close();
    }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
    main().catch(() => process.exitCode = 1);
}

import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import {randomBytes} from 'node:crypto'
const require = createRequire(resolve(process.env.STANDBY_PROBE_TOOLS ?? '/tmp/dsh-standby-dev/desktop-probe-tools', 'package.json'))
const { chromium } = require('playwright')
let text = ''
for await (const chunk of process.stdin) text += chunk
const authenticatedUrl = text.trim()
const browser = await chromium.launch({channel: 'chrome', headless: true})
try {
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', e => errors.push(e.message.replace(/https?:\/\/\S+/g, '<url>')))
  page.on('console', msg => { if (['warning','error'].includes(msg.type())) errors.push(msg.text().replace(/https?:\/\/\S+/g, '<url>')) })
  await page.goto(authenticatedUrl, {waitUntil: 'domcontentloaded'})
  const welcome = page.getByRole('dialog').filter({hasText: /预览|Preview Notice/})
  try { await welcome.waitFor({state: 'visible', timeout: 8000}) } catch { /* Existing profiles may already have acknowledged this notice. */ }
  if (await welcome.isVisible()) await welcome.getByRole('button', {name: /^(继续|Continue)$/}).click()
  await page.keyboard.press('Escape')
  const dismiss = page.getByRole('button', {name: /^(稍后|关闭|跳过|知道了|以后再说|Later|Close|Skip|Got it)$/i})
  if (await dismiss.count()) await dismiss.first().click()
  try {
    await page.getByText('Codex standby 探针', {exact: true}).click({timeout: 15000})
  } catch (error) {
    const dialogs = await page.locator('[role="dialog"], [role="presentation"]').evaluateAll(nodes => nodes.map(n => ({role: n.getAttribute('role'), text: n.textContent?.slice(0, 1500), buttons: Array.from(n.querySelectorAll('button')).map(b => b.getAttribute('aria-label') ?? b.textContent)})))
    console.log(JSON.stringify({type: 'dialog-diagnostic', dialogs, errors}))
    throw error
  }
  await page.getByTestId('codex-standby-probe-panel').waitFor()
  await page.waitForFunction(() => { const out = document.querySelector('[data-testid="remote-report"]'); return out && out.textContent !== 'waiting' })
  console.log(JSON.stringify({phase:'before-reopen', report: await page.locator('[data-testid="remote-report"]').allTextContents(), errors}))
  await page.getByRole('button', {name: '返回会话', exact: true}).click()
  await page.getByText('Codex standby 探针', {exact: true}).click()
  await page.getByTestId('codex-standby-probe-panel').waitFor()
  await page.reload({waitUntil: 'domcontentloaded'})
  await page.getByText('Codex standby 探针', {exact: true}).click()
  await page.getByTestId('codex-standby-probe-panel').waitFor()
  try { await page.getByTestId('remote-report').filter({hasText: 'synthetic-declined'}).waitFor() } catch (error) {
    console.log(JSON.stringify({remoteReport: await page.locator('[data-testid="remote-report"]').allTextContents(), panelText: await page.locator('[data-testid="codex-standby-probe-panel"]').allTextContents(), errors}))
    throw error
  }
  const remote = JSON.parse(await page.getByTestId('remote-report').textContent())
  if (remote.seqs.join(',') !== '1,2' || remote.resumed.join(',') !== '3,4') throw new Error('Stream cursor verification failed')
  if(process.argv.includes('--approval')){
    for(const method of ['item/commandExecution/requestApproval','item/fileChange/requestApproval']){
      await page.getByTestId('live-approval').filter({hasText:method}).waitFor({timeout:120000})
      await page.getByRole('button',{name:'拒绝实验请求',exact:true}).click()
      await page.getByTestId('approval-decisions').filter({hasText:method}).waitFor()
    }
    console.log(JSON.stringify({type:'desktop-live-approvals',decisions:await page.getByTestId('approval-decisions').textContent()}))
  }
  if(process.argv.includes('--direct')){
    await page.getByTestId('direct-text').fill(`STANDBY_DIRECT_SYNTHETIC ${randomBytes(16).toString('hex')}`)
    await page.getByTestId('direct-send').click()
    await page.getByTestId('direct-report').filter({hasText:'awaiting-recall'}).waitFor({timeout:180000})
    const first=JSON.parse(await page.getByTestId('direct-report').textContent())
    await page.getByTestId('direct-text').fill('STANDBY_DIRECT_RECALL')
    await page.getByTestId('direct-send').click()
    await page.getByTestId('direct-report').filter({hasText:'complete'}).waitFor({timeout:180000})
    const second=JSON.parse(await page.getByTestId('direct-report').textContent())
    console.log(JSON.stringify({type:'desktop-direct-input',first,second}))
  }
  console.log(JSON.stringify({type: 'desktop-ui-result', url: new URL(authenticatedUrl).origin, panelMounted: true, reopenAfterRefresh: true, remote, errors}))
} finally { await browser.close() }

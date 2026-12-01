/**
 * Start the landing dev/preview server first. No repository dependency required:
 * PLAYWRIGHT_MODULE=/tmp/opencode/landing-motion-tools/node_modules/playwright/index.mjs \
 *   node apps/landing/tests/motion.mjs
 * Optional: BASE_URL, APP_URL, MOTION_RESULTS.
 */
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';

const playwright = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const url = process.env.BASE_URL || 'http://localhost:4322';
const appUrl = process.env.APP_URL || 'http://localhost:5173';
const results = [];
const widths = [320, 360, 390, 480, 640, 860, 960, 1440];
const subtitle = 'Menos tempo organizando, mais tempo cuidando. Reúna agenda, pacientes e documentos em um só lugar.';

// Sample computed styles each rendered frame, not merely selector support.
async function sampleFaq(page, action) {
  await page.evaluate(() => {
    const details = document.querySelector('[data-motion-faq] details');
    window['faqFrames'] = [];
    const sample = () => {
      const content = getComputedStyle(details, '::details-content');
      const symbol = getComputedStyle(details.querySelector('summary span'));
      window['faqFrames'].push({
        open: details.open, opacity: Number(content.opacity),
        duration: content.transitionDuration, symbolDuration: symbol.transitionDuration,
        transform: symbol.transform,
        input: details.getAttribute('data-motion-input'),
      });
      if (window['faqFrames'].length < 22) requestAnimationFrame(sample);
    };
    details.querySelector('summary').addEventListener('click', () => requestAnimationFrame(sample), { once: true });
  });
  await action();
  await page.waitForFunction(() => window['faqFrames'].length === 22);
  return page.evaluate(() => window['faqFrames']);
}

async function observeAudit(page) {
  await page.addInitScript(() => {
    window.noticeAudit = { observed: [], removed: [], batches: [], states: [] };
    const Native = window.IntersectionObserver;
    window.IntersectionObserver = class extends Native {
      constructor(callback, options) {
        super((entries, observer) => {
          const notices = entries.filter((e) => e.target.matches('[data-motion-notice]'));
          if (notices.length) window.noticeAudit.batches.push(notices.map((e) => ({
            name: e.target.dataset.motionNotice, visible: e.isIntersecting,
            width: e.intersectionRect.width, height: e.intersectionRect.height,
          })));
          callback(entries, observer);
        }, options);
      }
      observe(target) {
        if (target.matches('[data-motion-notice]')) window.noticeAudit.observed.push(target.dataset.motionNotice);
        return super.observe(target);
      }
      unobserve(target) {
        if (target.matches('[data-motion-notice]')) window.noticeAudit.removed.push(target.dataset.motionNotice);
        return super.unobserve(target);
      }
    };
    document.addEventListener('DOMContentLoaded', () => {
      new MutationObserver((records) => {
        for (const record of records) {
          if (record.target.matches('[data-motion-notice]')) {
            window.noticeAudit.states.push({
              name: record.target.dataset.motionNotice,
              attr: record.attributeName, old: record.oldValue,
              value: record.target.getAttribute(record.attributeName),
            });
          }
        }
      }).observe(document.body, { subtree: true, attributes: true, attributeOldValue: true });
    });
  });
}

async function noticeStyles(page) {
  return page.locator('[data-motion-notice]').evaluateAll((nodes) => nodes.map((node) => {
    const css = getComputedStyle(node);
    return {
      name: node.dataset.motionNotice, pending: node.hasAttribute('data-motion-pending'),
      ready: node.hasAttribute('data-motion-ready'), opacity: Number(css.opacity),
      duration: css.transitionDuration, delay: css.transitionDelay,
      transform: css.transform, property: css.transitionProperty,
    };
  }));
}

for (const name of ['chromium', 'firefox', 'webkit']) {
  let browser;
  try {
    browser = await playwright[name].launch();
  } catch (error) {
    results.push({ engine: name, unavailable: String(error) });
    continue;
  }
  const result = { engine: name, version: browser.version(), checks: [], limitations: [] };
  results.push(result);
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 700 } });
    await page.goto(url);
    await page.locator('[data-motion-faq]').waitFor();
    for (const width of widths) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate(() => document.querySelectorAll('details').forEach((d) => { d.open = true; }));
      const clipping = await page.evaluate(() => {
        const nodes = document.querySelectorAll('.hero .copy, .hero .agenda, .hero .toast, .hero .cta a, .faq summary, .faq summary span, .faq details p');
        return [...nodes].filter((node) => {
          const rect = node.getBoundingClientRect();
          // The native summary's rotated symbol may extend its content box,
          // but is not clipped (overflow is visible). Check its visual rect.
          const textOverflow = !node.matches('summary, summary span') && node.scrollWidth > node.clientWidth + 1;
          return rect.left < -1 || rect.right > innerWidth + 1 || textOverflow;
        }).map((node) => node.outerHTML.slice(0, 120));
      });
      assert.deepEqual(clipping, [], `clipping at ${width}`);
      const overflow = await page.evaluate(() => ({
        width: document.documentElement.scrollWidth,
        outsideHeader: [...document.querySelectorAll('body *')].filter((node) => {
          const rect = node.getBoundingClientRect();
          return !node.closest('header') && (rect.left < -1 || rect.right > innerWidth + 1);
        }).map((node) => node.tagName),
      }));
      assert.deepEqual(overflow.outsideHeader, [], `non-header overflow at ${width}`);
      if (width === 320 && overflow.width > width) {
        // Reproduced unchanged at 334px in the seeded baseline, before motion.
        assert(overflow.width <= 334, 'existing header overflow must not increase');
        result.limitations.push('Preexisting header overflow at 320px: document 334px; unchanged from seeded baseline');
      } else {
        assert.equal(overflow.width, width);
      }
    }
    result.checks.push('eight widths: viewport overflow and hero/FAQ content clipping');
    assert.equal(await page.locator('.hero .cta a').nth(0).getAttribute('href'), `${appUrl}/cadastro`);
    assert.equal(await page.locator('.hero .cta a').nth(1).getAttribute('href'), `${appUrl}/login`);
    assert.equal(await page.locator('.subtitle').textContent(), subtitle);
    for (const [motion, duration] of [['no-preference', '0.2s'], ['reduce', '0.1s']]) {
      await page.emulateMedia({ reducedMotion: motion });
      const style = await page.locator('.subtitle').evaluate((node) => {
        const css = getComputedStyle(node);
        const animation = node.getAnimations()[0];
        return {
          duration: css.animationDuration, delay: css.animationDelay, transform: css.transform,
          properties: animation.effect.getKeyframes().flatMap((frame) => Object.keys(frame)),
        };
      });
      assert.equal(style.duration, duration);
      assert.equal(style.delay, '0s');
      assert.equal(style.transform, 'none');
      assert(!style.properties.includes('transform'));
    }
    result.checks.push('CTA hrefs, complete subtitle, opacity-only 200/100ms with zero delay');

    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.evaluate(() => document.querySelectorAll('details').forEach((d) => { d.open = false; }));
    const summary = page.locator('[data-motion-faq] summary').first();
    await summary.scrollIntoViewIfNeeded();
    await page.waitForTimeout(250);
    const pointerFrames = await sampleFaq(page, () => summary.click());
    assert(pointerFrames.every((frame) => frame.open && frame.input === 'pointer'));
    const fading = pointerFrames.some((frame) => frame.opacity > 0 && frame.opacity < 1);
    if (name === 'chromium') assert(fading, 'Chromium must render the pointer fade');
    if (!fading) result.limitations.push('FAQ selector supported but no rendered opacity interpolation; native instant opening');
    assert.equal(pointerFrames.at(-1).opacity, 1);
    assert.equal(pointerFrames.at(-1).duration, '0.16s');
    assert.equal(pointerFrames.at(-1).symbolDuration, '0.2s');
    // Pointer -> keyboard: close and reopen with each native key.
    for (const key of ['Enter', 'Space']) {
      await summary.press(key);
      assert.equal(await summary.evaluate((node) => node.parentElement.open), false);
      const frames = await sampleFaq(page, () => summary.press(key));
      assert(frames.every((frame) => frame.open && frame.input === null && frame.opacity === 1));
      assert(frames.every((frame) => frame.duration === '0s' && frame.symbolDuration === '0s'));
    }
    await summary.click(); // close
    const pointerAgain = await sampleFaq(page, () => summary.click());
    assert.equal(pointerAgain.at(-1).input, 'pointer');
    await page.locator('[data-motion-faq] summary').nth(1).click();
    assert.equal(await page.locator('[data-motion-faq] details[open]').count(), 2);
    // Untrusted activation must not inherit the pointer flag.
    await summary.evaluate((node) => node.click());
    const assistive = await sampleFaq(page, () => summary.evaluate((node) => node.click()));
    assert(assistive.every((frame) => frame.input === null && frame.opacity === 1 && frame.symbolDuration === '0s'));
    await summary.click();
    await summary.scrollIntoViewIfNeeded();
    const box = await summary.boundingBox();
    for (let i = 0; i < 9; i++) await page.mouse.click(box.x + 8, box.y + box.height / 2);
    await page.waitForTimeout(250);
    assert.equal(await summary.evaluate((node) => node.parentElement.open), true);
    assert.equal(await summary.evaluate((node) => getComputedStyle(node.parentElement, '::details-content').opacity), '1');
    assert.equal(await summary.evaluate((node) => document.activeElement === node), true);
    result.checks.push(`pointer opacity sampled (${fading ? 'interpolation verified' : 'instant fallback'}); Enter/Space immediate; pointer-keyboard-pointer; untrusted activation; multi-open; rapid toggles retain focus and opacity`);

    await page.emulateMedia({ reducedMotion: 'reduce' });
    await summary.click();
    const reducedFrames = await sampleFaq(page, () => summary.click());
    assert(reducedFrames.every((frame) => frame.transform === 'none' && frame.symbolDuration === '0s'));
    assert.equal(reducedFrames.at(-1).duration, '0.1s');
    assert.equal(await summary.locator('span').evaluate((node) => getComputedStyle(node, '::before').content), '"−"');
    await summary.press('Enter');
    assert.equal(await summary.locator('span').evaluate((node) => getComputedStyle(node, '::before').content), '"+"');
    result.checks.push('reduced FAQ: 100ms pointer fade, static +/−, immediate keyboard');
    await page.close();

    // Native observer, both notices entering the same viewport update.
    const notices = await browser.newPage({ viewport: { width: 390, height: 600 } });
    await observeAudit(notices);
    await notices.goto(url);
    await notices.waitForFunction(() => document.querySelectorAll('[data-motion-pending]').length === 2);
    await notices.waitForTimeout(100);
    await notices.evaluate(() => {
      window.noticeFrames = [];
      const sample = () => {
        window.noticeFrames.push([...document.querySelectorAll('[data-motion-notice]')].map((node) => Number(getComputedStyle(node).opacity)));
        if (window.noticeFrames.length < 25) requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
      scrollTo({ top: document.querySelector('.preview').getBoundingClientRect().top + scrollY - 20, behavior: 'instant' });
    });
    await notices.waitForFunction(() => document.querySelectorAll('[data-motion-ready]').length === 2);
    await notices.waitForFunction(() => window.noticeFrames.length === 25);
    let styles = await noticeStyles(notices);
    assert(styles.every((style) => style.opacity === 1 && style.duration === '0.2s' && style.transform === 'none' && style.property === 'opacity'));
    assert.equal(styles.find((style) => style.name === 'signed').delay, '0.06s');
    assert.equal(styles.find((style) => style.name === 'anamnese').delay, '0s');
    const noticeFrames = await notices.evaluate(() => window.noticeFrames);
    assert(noticeFrames.some((frame) => frame.some((opacity) => opacity > 0 && opacity < 1)), 'real notice interpolation');
    await notices.emulateMedia({ reducedMotion: 'reduce' });
    assert((await noticeStyles(notices)).every((style) => style.delay === '0s' && style.duration === '0.1s'));
    await notices.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
    await notices.waitForTimeout(100);
    await notices.locator('.preview').scrollIntoViewIfNeeded();
    await notices.waitForTimeout(100);
    const audit = await notices.evaluate(() => window.noticeAudit);
    assert.deepEqual(audit.observed.sort(), ['anamnese', 'signed']);
    assert.deepEqual(audit.removed.sort(), ['anamnese', 'signed']);
    assert((await noticeStyles(notices)).every((style) => style.opacity === 1 && !style.pending));
    result.checks.push('native observer: one observation/unobserve per notice, actual fade, shared-batch 60ms stagger, no replay');
    await notices.close();

    // Separate entries receive no stagger. Change the preference mid-entrance.
    const separate = await browser.newPage({ viewport: { width: 390, height: 600 } });
    await separate.goto(url);
    await separate.waitForFunction(() => document.querySelectorAll('[data-motion-pending]').length === 2);
    await separate.evaluate(() => scrollTo({ top: document.querySelector('.signed').getBoundingClientRect().top + scrollY - innerHeight + 4, behavior: 'instant' }));
    await separate.waitForFunction(() => document.querySelectorAll('[data-motion-ready]').length === 1);
    styles = await noticeStyles(separate);
    assert(styles.find((style) => style.ready).delay === '0s');
    await separate.emulateMedia({ reducedMotion: 'reduce' });
    await separate.locator('.anamnese').scrollIntoViewIfNeeded();
    await separate.waitForFunction(() => document.querySelectorAll('[data-motion-ready]').length === 2);
    await separate.waitForTimeout(150);
    styles = await noticeStyles(separate);
    assert(styles.every((style) => style.opacity === 1 && style.duration === '0.1s' && style.delay === '0s'));
    result.checks.push('separate notice entries: zero delay; preference change finishes visible at 100ms');
    await separate.close();

    // A desktop composition already in view is never hidden or observed.
    const desktop = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    await observeAudit(desktop);
    await desktop.goto(url);
    await desktop.waitForTimeout(200);
    assert((await noticeStyles(desktop)).every((style) => style.opacity === 1 && !style.pending && !style.ready));
    assert.deepEqual(await desktop.evaluate(() => window.noticeAudit.observed), []);
    assert.equal(await desktop.locator('.preview').evaluate((node) => getComputedStyle(node).animationName), 'none');
    result.checks.push('already-visible desktop notices untouched; agenda container static');
    await desktop.close();

    for (const fallback of ['no-js', 'no-observer', 'observer-throws', 'hidden', 'late-script']) {
      const fallbackPage = await browser.newPage({
        javaScriptEnabled: fallback !== 'no-js',
        viewport: { width: fallback === 'late-script' ? 1440 : 390, height: 1000 },
      });
      if (fallback === 'no-observer') await fallbackPage.addInitScript(() => { delete window.IntersectionObserver; });
      if (fallback === 'observer-throws') await fallbackPage.addInitScript(() => {
        window.IntersectionObserver = class {
          count = 0;
          observe() {
            if (++this.count === 2) throw new Error('Test partial observer preparation failure');
          }
          disconnect() {}
        };
      });
      if (fallback === 'hidden') await fallbackPage.addInitScript(() => {
        Object.defineProperty(document, 'hidden', { get: () => true });
      });
      if (fallback === 'late-script') {
        await fallbackPage.route('**/*', async (route) => {
          if (route.request().resourceType() === 'script') await new Promise((resolve) => setTimeout(resolve, 300));
          await route.continue();
        });
      }
      await fallbackPage.goto(url);
      await fallbackPage.waitForTimeout(400);
      assert((await noticeStyles(fallbackPage)).every((style) => style.opacity === 1 && !style.pending));
      if (fallback === 'no-js') {
        const control = fallbackPage.locator('summary').first();
        await control.click();
        assert.equal(await control.evaluate((node) => node.parentElement.open), true);
        assert.equal(await control.evaluate((node) => getComputedStyle(node.parentElement, '::details-content').opacity), '1');
        assert.equal(await control.locator('span').evaluate((node) => getComputedStyle(node).transitionDuration), '0s');
        await fallbackPage.evaluate(() => [...document.styleSheets].forEach((sheet) => { sheet.disabled = true; }));
        assert.equal(await fallbackPage.locator('.subtitle').textContent(), subtitle);
      }
      await fallbackPage.close();
    }
    result.checks.push('no JS/CSS, missing/failing observer, initially hidden document, late scripts: static safe fallbacks');
    if (name === 'chromium') {
      const touch = await browser.newPage({ hasTouch: true, viewport: { width: 390, height: 800 } });
      await touch.goto(url);
      const control = touch.locator('summary').first();
      const frames = await sampleFaq(touch, () => control.tap());
      assert(frames.every((frame) => frame.open && frame.input === 'pointer'));
      assert(frames.some((frame) => frame.opacity > 0 && frame.opacity < 1));
      result.checks.push('native touch tap classified as pointer and renders fade');
      await touch.close();
    }
  } catch (error) {
    result.failure = error.stack;
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
}
console.log(JSON.stringify(results, null, 2));
if (process.env.MOTION_RESULTS) await writeFile(process.env.MOTION_RESULTS, JSON.stringify(results, null, 2));
assert(results.some((result) => result.engine === 'chromium' && !result.unavailable), 'Chromium must run');

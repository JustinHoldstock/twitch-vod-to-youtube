// YouTube Studio helpers for Claude. Paste the whole file into the built-in browser's
// javascript tool on a studio.youtube.com tab, then call the functions below.
// Written against Studio in Dec 2026. Studio changes its markup now and then:
// if a selector misses, look at the page and fix it here.
//
// Upload flow (upload dialog open after the creator picked the files):
//   await __gnp.uploadAll(items)          // items = contents of <session>/upload.json
//   -> fills title, description, "not made for kids", Private, verifies, saves each one
//   await __gnp.progress()                // upload percent per file
//   __gnp.rows()                          // titles, ids, visibility of the content list
//
// Publish flow (ONLY for videos the creator named in chat). Run on a SEPARATE tab from the
// one holding uploads, since leaving that page kills uploads in progress:
//   navigate to https://studio.youtube.com/video/<id>/edit, click the "Private"
//   visibility control (find "Private", click it), then:
//   await __gnp.publishOpenEditor()       // selects Public, Done, Save; returns toast

window.__gnp = {
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),

  async waitFor(fn, ms = 15000) {
    const t = Date.now();
    while (Date.now() - t < ms) {
      const v = fn();
      if (v) return v;
      await this.sleep(250);
    }
    throw new Error('timeout');
  },

  /** Replaces a contenteditable's text. Studio prefills the title with the file name, so select all first. */
  setText(el, text) {
    el.focus();
    const r = document.createRange();
    r.selectNodeContents(el);
    const s = getSelection();
    s.removeAllRanges();
    s.addRange(r);
    document.execCommand('insertText', false, text);
  },

  dialog() {
    return document.querySelector('ytcp-uploads-dialog');
  },

  async closeInfoDialog() {
    const c = [...document.querySelectorAll('ytcp-button, button')].find((b) => b.innerText?.trim() === 'Close' && b.offsetParent);
    if (c) {
      c.click();
      await this.sleep(800);
    }
  },

  /** Opens the details editor for one file in the multi-upload list and fills it. */
  async fill(fileName, title, desc) {
    await this.closeInfoDialog();
    const edit = await this.waitFor(() =>
      [...document.querySelectorAll('[aria-label]')].find((e) => e.getAttribute('aria-label') === 'Edit video ' + fileName),
    );
    edit.click();
    const d = await this.waitFor(() => {
      const d = this.dialog();
      return d?.querySelector('#title-textarea #textbox') && d;
    });
    await this.sleep(1000);
    this.setText(d.querySelector('#title-textarea #textbox'), title);
    this.setText(d.querySelector('#description-textarea #textbox'), desc);
    d.querySelector('tp-yt-paper-radio-button[name="VIDEO_MADE_FOR_KIDS_NOT_MFK"]').click();
    await this.sleep(500);
    for (let i = 0; i < 3; i++) {
      d.querySelector('#next-button').click();
      await this.sleep(1200);
    }
    const priv = await this.waitFor(() => d.querySelector('tp-yt-paper-radio-button[name="PRIVATE"]'));
    priv.click();
    await this.sleep(500);
  },

  /** Re-reads the Details step, refuses to save if anything is off, then saves as Private. */
  async verifyAndSave(title, desc) {
    const d = this.dialog();
    d.querySelector('#step-badge-0').click();
    await this.sleep(1200);
    const got = {
      title: d.querySelector('#title-textarea #textbox')?.innerText.trim(),
      desc: d.querySelector('#description-textarea #textbox')?.innerText.trim(),
      notKids: d.querySelector('tp-yt-paper-radio-button[name="VIDEO_MADE_FOR_KIDS_NOT_MFK"]')?.getAttribute('aria-checked'),
    };
    if (got.title !== title || got.desc !== desc.trim() || got.notKids !== 'true') return { saved: false, got };
    d.querySelector('#step-badge-3').click();
    await this.sleep(1200);
    const priv = d.querySelector('tp-yt-paper-radio-button[name="PRIVATE"]');
    if (priv.getAttribute('aria-checked') !== 'true') {
      priv.click();
      await this.sleep(500);
    }
    if (priv.getAttribute('aria-checked') !== 'true') return { saved: false, reason: 'private not set' };
    const url = [...d.querySelectorAll('a')].map((a) => a.href).find((h) => /youtu\.be/.test(h));
    d.querySelector('#done-button').click();
    await this.sleep(2500);
    return { saved: true, url, title: got.title };
  },

  /** items: [{file, title, description}] from upload.json. */
  async uploadAll(items) {
    const out = [];
    for (const it of items) {
      try {
        await this.fill(it.file, it.title, it.description);
        out.push({ file: it.file, ...(await this.verifyAndSave(it.title, it.description)) });
      } catch (e) {
        out.push({ file: it.file, error: String(e) });
      }
    }
    await this.closeInfoDialog();
    return out;
  },

  progress() {
    return [...document.querySelectorAll('ytcp-multi-progress-monitor li, ytcp-multi-progress-monitor .row')].map((r) =>
      r.innerText.replace(/\s+/g, ' ').trim(),
    );
  },

  /** Content list rows: id, title, visibility. Videos and Shorts are separate tabs in Studio. */
  rows() {
    return [...document.querySelectorAll('ytcp-video-row')].map((r) => {
      const t = r.innerText.replace(/\s+/g, ' ');
      return {
        id: (r.querySelector('a[href*="/video/"]')?.href || '').match(/video\/([^/]+)/)?.[1],
        title: t.match(/\d:\d\d (.*?) \|/)?.[1],
        visibility: (t.match(/\b(Public|Private|Unlisted|Scheduled)\b/g) || []).join(','),
      };
    });
  },

  /** On a video's edit page with the visibility menu already open. Returns what Studio said. */
  async publishOpenEditor() {
    const notices = document.body.innerText.match(/Notices\s+([^\n]*)/)?.[1];
    if (notices && notices.trim() !== '\u2014') return { published: false, reason: `notices: ${notices}` };
    const pub = [...document.querySelectorAll('tp-yt-paper-radio-button[name="PUBLIC"]')].find((r) => r.offsetParent);
    if (!pub) return { published: false, reason: 'visibility menu not open' };
    pub.click();
    await this.sleep(700);
    const done = [...document.querySelectorAll('ytcp-button')].find((b) => b.offsetParent && b.innerText.trim() === 'Done');
    done?.click();
    await this.sleep(1000);
    const label = document.body.innerText.match(/Visibility\s+(\w+)/)?.[1];
    if (pub.getAttribute('aria-checked') !== 'true' || label !== 'Public') return { published: false, label };
    const save = [...document.querySelectorAll('ytcp-button')].find((b) => b.offsetParent && b.innerText.trim() === 'Save');
    save.click();
    await this.sleep(3500);
    return { published: true, toast: document.querySelector('ytcp-toast, tp-yt-paper-toast')?.innerText };
  },
};
'__gnp ready';

// Backup export/restore controls and Gym Pro email unlock restore flow.
import { readBackup, writeBackup } from '../../src/rpg/backup.js';
import { CLASS_BY_ID } from '../../src/rpg/classes.js';
import { createProfile, sanitizeProfile, serialize } from '../../src/rpg/state.js';
import { restorePro, proStatus } from '../../src/rpg/pro.js';

export function wireBackupControls(ctx) {
  const { el, saveKey, getProfile, setProfile, identifyProfile, renderMap, show, onRestoreReset } = ctx;
  let pendingRestore = null;

  el('btnBackup').onclick = () => {
    pendingRestore = null;
    el('btnConfirmRestore').hidden = true;
    try {
      const profile = getProfile();
      if (!profile) throw new Error('No save');
      el('backupText').value = writeBackup(profile);
      el('backupText').focus(); el('backupText').select();
      el('backupStatus').textContent = 'Backup prepared. Copy this text into a private note. Nothing is uploaded.';
    } catch { el('backupStatus').textContent = 'No valid progress to back up.'; }
  };

  el('backupText').oninput = () => { pendingRestore = null; el('btnConfirmRestore').hidden = true; };

  el('btnRestore').onclick = () => {
    pendingRestore = null;
    el('btnConfirmRestore').hidden = true;
    try {
      pendingRestore = sanitizeProfile(readBackup(el('backupText').value));
      if (!pendingRestore) throw new Error('Invalid backup');
      el('backupStatus').textContent = `Valid backup: ${CLASS_BY_ID[pendingRestore.classId].name}, ${pendingRestore.handsPlayed} hands, ${pendingRestore.badges.length} badges. Confirm to replace local progress.`;
      el('btnConfirmRestore').hidden = false;
    } catch { el('backupStatus').textContent = 'Invalid or unsupported backup. Your progress is unchanged.'; }
  };

  el('btnConfirmRestore').onclick = () => {
    if (!pendingRestore) return;
    try {
      const restored = sanitizeProfile(pendingRestore);
      if (!restored) throw new Error('Invalid backup');
      localStorage.setItem(saveKey, serialize(restored));
      el('saveStatus').hidden = true;
      setProfile(restored);
      pendingRestore = null;
      onRestoreReset();
      identifyProfile(restored);
      el('btnConfirmRestore').hidden = true;
      el('btnContinue').disabled = false;
      el('btnContinue').hidden = false;
      renderMap(); show('scr-map');
      el('backupStatus').textContent = 'Progress restored on this browser. Nothing was uploaded.';
    } catch { el('backupStatus').textContent = 'Restore failed. Browser storage may be full or blocked.'; }
  };
}

export async function handleProRestoreRequest(ctx, email) {
  const { el, defaultClass, getProfile, setProfile, save, applyPalette, renderMap } = ctx;
  const status = el('proRestoreStatus');
  const btn = el('btnProRestore');
  const trimmed = String(email || '').trim();
  if (!trimmed) { if (status) status.textContent = 'Enter the Ko-fi email you used at checkout.'; return; }
  let profile = getProfile();
  if (!profile) {
    profile = createProfile(defaultClass);
    profile.createdAt = new Date().toISOString();
    setProfile(profile);
    save();
    applyPalette(defaultClass);
  }
  if (btn) btn.disabled = true;
  if (status) status.textContent = 'Fetching your unlock code…';
  try {
    const res = await fetch('/api/pro/restore', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: trimmed }),
    });
    let data = null;
    try { data = await res.json(); } catch {}
    if (!res.ok || !data?.ok || typeof data.code !== 'string') {
      const msg = data?.error === 'not_found' ? 'No Gym Pro purchase was found for that email yet.'
        : data?.error === 'expired' ? 'That Gym Pro code has expired.'
        : data?.error === 'unavailable' ? 'Gym Pro restore is not available yet. Please try again later.'
        : 'Could not restore Gym Pro. Check the email and try again.';
      if (status) status.textContent = msg;
      return;
    }
    const updated = await restorePro(profile, data.code);
    if (!updated) {
      if (status) status.textContent = 'The unlock code could not be verified on this device.';
      return;
    }
    setProfile({ ...profile, pro: updated.pro });
    save();
    const st = proStatus(getProfile());
    window.trackEvent?.('pro_unlocked', { tier: st.tier, exp: st.exp });
    if (status) status.textContent = st.tier === 'lifetime'
      ? 'Gym Pro is unlocked on this device (lifetime).'
      : 'Gym Pro is unlocked on this device.';
    if (!el('scr-map').hidden) renderMap();
  } catch {
    if (status) status.textContent = 'Restore failed. Check your connection and try again.';
  } finally {
    if (btn) btn.disabled = false;
  }
}

export function showProRestoreUI(ctx) {
  const { el, defaultClass, getProfile, setProfile, save, applyPalette, reduceMotion, renderMap, show } = ctx;
  if (!getProfile()) {
    const created = createProfile(defaultClass);
    created.createdAt = new Date().toISOString();
    setProfile(created);
    save();
    applyPalette(defaultClass);
  }
  renderMap();
  show('scr-map');
  const panel = el('proRestorePanel');
  if (panel) panel.hidden = false;
  const more = el('mapMore');
  if (more) more.open = true;
  const btn = el('btnProRestore');
  if (btn && !btn.dataset.wired) {
    btn.dataset.wired = '1';
    btn.onclick = () => handleProRestoreRequest(ctx, el('proRestoreEmail')?.value || '');
  }
  try { panel?.scrollIntoView({ behavior: reduceMotion() ? 'auto' : 'smooth', block: 'start' }); } catch {}
}

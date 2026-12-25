'use strict';
const $ = i => document.getElementById(i), mode = () => document.querySelector('[name=mode]:checked')?.value;
const parts = () => { $('join').hidden = mode() !== 'join'; $('share').hidden = mode() !== 'share'; };
function info(v) { $('info').hidden = !v.code; $('where').textContent = v.addresses.join('  or  ') || 'This computer is not on a network yet.'; $('code').textContent = v.code; $('rec').hidden = !v.mode || v.mode === 'join'; }
document.querySelectorAll('[name=mode]').forEach(r => r.onchange = parts);
desk.get().then(v => { if (v.mode) document.querySelector('[value=' + v.mode + ']').checked = true; $('addr').value = v.address; $('auto').checked = v.autostart; $('dir').textContent = v.folder; parts(); info(v); });
$('f').onsubmit = async e => {
  e.preventDefault(); $('err').textContent = '';
  const v = await desk.save({ mode: mode(), address: $('addr').value, autostart: $('auto').checked });
  if (v.error) { $('err').textContent = v.error; return; }
  if (v.mode === 'share') { info(v); $('info').scrollIntoView(); } else window.close();
};
$('fo').onclick = () => desk.folder();
$('bk').onclick = async () => { const v = await desk.backup(); $('bm').textContent = v.ok || v.error || ''; };

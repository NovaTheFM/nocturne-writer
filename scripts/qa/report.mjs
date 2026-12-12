import { writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { AREA_LABELS } from './checks.mjs';

const escape = value => String(value ?? '').replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/[&<>"']/g, character => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[character]));
const link = (root, filename) => encodeURI(relative(root, filename).replaceAll('\\', '/')).replaceAll('#', '%23').replaceAll('?', '%3F');

export function scenarioResults(data) {
  const rows = Array.isArray(data) ? data : data?.results;
  if (!Array.isArray(rows)) return [];
  return rows.flatMap(item => {
    const passed = item?.passed ?? item?.ok;
    const status = ['PASS', 'FAIL', 'SKIP'].includes(item?.status) ? item.status
      : typeof passed === 'boolean' ? (passed ? 'PASS' : 'FAIL') : null;
    if (!status) return [];
    return [{ name: item.name || item.kind || item.profile, status,
      error: item.error || item.errors?.join?.('\n'), durationMs: item.durationMs }];
  });
}

export function reportStatus(results, { requireNative = false, requireArtifacts = false } = {}) {
  if (results.some(result => ['FAIL', 'TIMEOUT', 'FLAKY', 'CANCELLED'].includes(result.status))) return 'FAIL';
  if (!results.length || results.some(result => !['PASS', 'SKIP'].includes(result.status))) return 'INCOMPLETE';
  if (results.some(result => result.status === 'SKIP' && ((requireNative && result.id === 'native-android') || (requireArtifacts && result.artifact)))) return 'INCOMPLETE';
  return results.some(result => result.status === 'SKIP') ? 'PASS_WITH_GAPS' : 'PASS';
}

export async function writeReports(directory, report) {
  const counts = Object.fromEntries(['PASS','FAIL','TIMEOUT','SKIP','CANCELLED','FLAKY','PENDING','RUNNING'].map(status => [status, report.results.filter(result=>result.status===status).length]));
  report.counts = counts;
  const coverage = Object.entries(AREA_LABELS).map(([id,label]) => {
    const checks = report.results.filter(result => result.areas?.includes(id));
    const status = checks.some(result => ['FAIL','TIMEOUT','CANCELLED','FLAKY'].includes(result.status)) ? 'FAIL'
      : checks.some(result => ['PENDING','RUNNING'].includes(result.status)) ? 'IN_PROGRESS' : checks.some(result => result.status==='SKIP') ? 'PARTIAL' : checks.length ? 'PASS' : 'NOT_SELECTED';
    return {id,label,status,checks:checks.map(result=>result.id)};
  });
  report.coverage = coverage;
  await writeFile(join(directory, 'results.json'), JSON.stringify(report, null, 2));
  const rows = report.results.map(result => {
    const paths = [...(result.evidence || []), ...(result.logPath ? [result.logPath] : [])];
    const scenarios=result.scenarios?.length?`<details ${result.scenarios.some(item=>item.status==='FAIL')?'open':''}><summary>Сценарии: ${result.scenarios.filter(item=>item.status==='PASS').length} / ${result.scenarios.length} PASS</summary><ul>${result.scenarios.map(item=>`<li data-scenario class="${escape(item.status)}">${escape(item.status)} · ${escape(item.name)}${item.error?`<pre>${escape(item.error)}</pre>`:''}</li>`).join('')}</ul></details>`:'';
    const evidence=paths.length?`<details><summary>Журнал и артефакты (${paths.length})</summary><div class="links">${paths.map(path=>`<a href="${escape(link(directory,path))}">${escape(relative(directory,path).replaceAll('\\','/'))}</a>`).join('')}</div></details>`:'';
    return `<article data-status="${escape(result.status)}"><div class="case-head"><strong>${escape(result.id)}</strong><b class="status ${escape(result.status)}">${escape(result.status)}</b><span>${((result.durationMs||0)/1000).toFixed(1)} s</span></div><p>${escape(result.reason || result.error || '')}</p><div class="areas">${(result.areas||[]).map(id=>escape(AREA_LABELS[id]||id)).join(' · ')}</div>${scenarios}${evidence}${result.tail&&result.status!=='PASS'?`<details><summary>Последний вывод</summary><pre>${escape(result.tail.slice(-5000))}</pre></details>`:''}</article>`;
  }).join('');
  const featureRows=report.features?`<h2>Инвентаризация функций</h2><p>OBSERVED означает вызов или касание в журнале. Успешность поведения подтверждают сценарии. NOT_OBSERVED означает отсутствие записи в телеметрии; функция могла проверяться через связанные действия.</p><p><a href="features.json">Полный список и исходники</a> · <a href="inventory.json">Начальная инвентаризация</a></p>${Object.entries(report.features).map(([kind,features])=>`<details><summary>${escape(kind)}: ${features.filter(feature=>feature.observed).length} / ${features.length} наблюдались</summary><ul>${features.map(feature=>`<li data-feature class="${feature.observed?'PASS':'PARTIAL'}">${escape(feature.name)} · ${feature.observed?'OBSERVED':'NOT_OBSERVED'} · ${escape(feature.file)}:${feature.line}</li>`).join('')}</ul></details>`).join('')}`:'';
  const html = `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Nocturne — проверка приложения</title><style>
  li{overflow-wrap:anywhere}
  :root{color-scheme:dark;font-family:system-ui,sans-serif;color:#eee9f6;background:#101015}*{box-sizing:border-box}body{max-width:1180px;margin:auto;padding:32px 20px}h1{font-size:28px;letter-spacing:-.03em;margin:8px 0}p{line-height:1.6;color:#b6afc2}header{border-bottom:1px solid #302a3b;padding-bottom:24px}code,pre{font-family:ui-monospace,monospace}code{overflow-wrap:anywhere}a{color:#bba1ff;text-decoration:none}a:hover{text-decoration:underline}.summary,.matrix,.case-head,.filters{display:flex;gap:12px;flex-wrap:wrap}.summary{margin:24px 0}.summary span,.matrix span{background:#1c1924;border:1px solid #332c40;border-radius:10px;padding:12px 16px}.matrix{margin:16px 0 32px}.matrix span{font-size:12px;padding:8px 12px}.status{font-size:12px;padding:5px 9px;border-radius:6px;background:#2a2533}.PASS{color:#91dcb5}.FAIL,.TIMEOUT,.FLAKY,.CANCELLED{color:#ffa5af}.SKIP,.PARTIAL,.INCOMPLETE,.PASS_WITH_GAPS{color:#e6c884}.NOT_SELECTED{color:#9992a5}.case-head{align-items:center}.case-head strong{flex:1;min-width:180px}.case-head>span{font-size:12px;color:#aaa1b7}article{padding:20px;border:1px solid #322b3e;border-radius:12px;margin:12px 0;background:#19161f}article p:empty{display:none}.areas{font-size:12px;color:#a49aaf;margin-top:12px}.links{display:flex;gap:10px;flex-wrap:wrap;font-size:12px;margin:12px 0}.links a{overflow-wrap:anywhere}pre{white-space:pre-wrap;overflow-wrap:anywhere;font-size:12px}input,select{font:inherit;padding:12px;border:1px solid #443953;border-radius:8px;background:#19161f;color:inherit;min-height:44px}input{flex:1;min-width:200px}.filters{position:sticky;top:0;background:#101015;padding:12px 0;z-index:1}details{margin-top:16px}summary{cursor:pointer}.notice{border-left:3px solid #b997f4;padding-left:16px}[hidden]{display:none!important}
  </style><body><header><small>NOCTURNE WRITER · APP TESTER</small><h1>Проверка Android и ПК</h1><p><b class="status ${escape(report.status)}">${escape(report.status)}</b> · ${escape(report.startedAt)} · ${escape(report.options.platform)} / ${escape(report.options.mode)}</p><p>Seed: <code>${escape(report.options.seed)}</code> · Commit: <code>${escape(report.commit)}</code></p><p>Состояние исходников: <code>${escape(report.fingerprint)}</code></p></header><div class="summary">${Object.entries(counts).filter(([,count])=>count).map(([status,count])=>`<span class="${status}">${status}: <b>${count}</b></span>`).join('')}</div><p class="notice">Мобильный Chromium проверяет интерфейс и сценарии ввода. Реальный APK проверяется отдельно через Android WebView. SKIP и PARTIAL обозначают пробелы в подтверждении. Снимки для оценки оформления и сравнения с утверждённым эталоном находятся в артефактах сценариев.</p><h2>Области проверки</h2><div class="matrix">${coverage.map(area=>`<span class="${area.status}" title="${escape(area.checks.join(', '))}">${escape(area.label)} · ${area.status}</span>`).join('')}</div><div class="filters"><input id="search" type="search" placeholder="Найти сценарий, область или ошибку" aria-label="Поиск сценариев"><select id="status" aria-label="Фильтр статуса"><option value="">Все статусы</option>${Object.keys(counts).map(status=>`<option>${status}</option>`).join('')}</select></div><main>${rows}</main><h2>Повторить</h2><pre>${escape(report.replay)}</pre><p><a href="results.json">JSON отчёт</a> · <a href="junit.xml">JUnit для CI</a></p><script>
  const search=document.getElementById('search'),status=document.getElementById('status');function filter(){const query=search.value.toLocaleLowerCase();document.querySelectorAll('article').forEach(row=>row.hidden=!!((status.value&&row.dataset.status!==status.value)||!row.textContent.toLocaleLowerCase().includes(query)));document.querySelectorAll('li[data-feature]').forEach(row=>row.hidden=!row.textContent.toLocaleLowerCase().includes(query))}search.addEventListener('input',filter);status.addEventListener('change',filter);
  </script></body></html>`;
  const diagnostics=report.diagnostics?.length?`<details><summary>Отдельные диагностические скрипты (${report.diagnostics.length})</summary><p>Эти файлы не дают подтверждение текущего интерфейса без дополнительной подготовки.</p><ul>${report.diagnostics.map(item=>`<li><code>${escape(item.file)}</code> — ${escape(item.reason)}</li>`).join('')}</ul></details>`:'';
  await writeFile(join(directory, 'index.html'), html.replace('</main>', `</main>${featureRows}${diagnostics}`));
  const failures = counts.FAIL + counts.TIMEOUT + counts.CANCELLED + counts.FLAKY;
  const cases = report.results.map(result=>`<testcase name="${escape(result.id)}" classname="nocturne.${escape(report.options.platform)}" time="${((result.durationMs||0)/1000).toFixed(3)}">${['SKIP','PENDING','RUNNING'].includes(result.status)?`<skipped message="${escape(result.reason||result.status)}"/>`:result.status!=='PASS'?`<failure type="${escape(result.status)}" message="${escape(result.error||result.reason||result.status)}">${escape(result.tail||'')}</failure>`:''}</testcase>`).join('');
  await writeFile(join(directory,'junit.xml'),`<?xml version="1.0" encoding="UTF-8"?><testsuite name="Nocturne App Tester" tests="${report.results.length}" failures="${failures}" skipped="${counts.SKIP+counts.PENDING+counts.RUNNING}">${cases}</testsuite>`);
}

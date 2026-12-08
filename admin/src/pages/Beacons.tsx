// Beacon registry: statuses kept apart (planned / map_checked / virtual demo / installed / verified / inactive),
// CSV & GeoJSON import with a validation pass first, CSV export.
import { useEffect, useState } from 'react';
import { api, API_URL, getToken } from '../api';
import { BEACON_STATUS_LABEL } from '../layers';

const STATUSES = ['planned', 'map_checked', 'virtual_demo', 'installed', 'verified', 'inactive'];
const TEMPLATE =
  'name,beacon_type,latitude,longitude,uuid,major,minor,installation_status,last_verified_at,source,confidence,description,associated_entrance,purpose,announcement\n' +
  'Вход на набережную (пример),ibeacon,53.29845,69.37935,,,,planned,,plan,,Место установки требует проверки,,embankment,\n';

function download(name: string, text: string, type = 'text/csv;charset=utf-8') {
  const url = URL.createObjectURL(new Blob(['﻿' + text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

export function Beacons() {
  const [rows, setRows] = useState<any[]>([]);
  const [stats, setStats] = useState<any>(null);
  const [filter, setFilter] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [result, setResult] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = () => {
    api(`/admin/beacons/registry${filter ? `?status=${filter}` : ''}`).then(setRows).catch((e) => setErr(e.message));
    api('/admin/beacons/stats').then(setStats).catch(() => undefined);
  };
  useEffect(load, [filter]);

  const upload = async (dry: boolean) => {
    if (!file) return;
    setBusy(true);
    setErr(null);
    const form = new FormData();
    form.append('file', file);
    form.append('dry_run', dry ? 'true' : 'false');
    try {
      setResult(await api('/admin/beacons/import', { method: 'POST', body: form }));
      if (!dry) load();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };

  const exportCsv = async () => {
    const res = await fetch(`${API_URL}/admin/beacons/registry.csv`, { headers: { Authorization: `Bearer ${getToken()}` } });
    download('sluh-beacons.csv', (await res.text()).replace(/^﻿/, ''));
  };

  return (
    <>
      <h1>Маячки и ориентиры</h1>
      <div className="card muted" style={{ fontSize: 14 }}>
        Физический BLE-маячок, виртуальный демо-ориентир и запланированное место — разные сущности. Навигация по маячкам использует только статусы
        «установлен» и «проверен на месте»; виртуальные срабатывают только в Demo Mode, запланированные — никогда. Без маячков навигация работает по GPS.
      </div>
      {err ? <div className="error" role="alert">{err}</div> : null}
      <div className="kpis">
        {STATUSES.map((s) => (
          <button key={s} className={`card kpi${filter === s ? ' on' : ''}`} style={{ textAlign: 'left' }} onClick={() => setFilter(filter === s ? '' : s)} aria-pressed={filter === s}>
            <div className="v">{stats?.[s] ?? '—'}</div>
            <div className="l">{BEACON_STATUS_LABEL[s]}</div>
          </button>
        ))}
        <div className="card kpi">
          <div className="v">{stats?.physical_total ?? '—'}</div>
          <div className="l">физически существуют (установлен + проверен)</div>
        </div>
      </div>

      <div className="card" style={{ display: 'grid', gap: 10 }}>
        <h2>Импорт CSV / GeoJSON</h2>
        <div className="muted" style={{ fontSize: 13 }}>
          Для «installed» и «verified» обязательны UUID, major, minor; для «verified» — дата проверки last_verified_at. Файл импортируется целиком: при любой ошибке
          ничего не сохраняется.
        </div>
        <div className="row">
          <input type="file" accept=".csv,.geojson,.json,text/csv,application/geo+json" aria-label="Файл маячков" onChange={(e) => setFile(e.target.files?.[0] ?? null)} style={{ width: 'auto' }} />
          <button disabled={!file || busy} onClick={() => void upload(true)}>
            Проверить файл
          </button>
          <button className="primary" disabled={!file || busy || !result?.ok || !result?.dry_run} onClick={() => void upload(false)}>
            Импортировать
          </button>
          <button onClick={() => download('sluh-beacons-template.csv', TEMPLATE)}>Шаблон CSV</button>
          <button onClick={() => void exportCsv()}>Экспорт реестра (CSV)</button>
        </div>
        {result ? (
          <div role="status">
            {result.dry_run ? 'Проверка' : 'Импорт'}: строк {result.rows}, корректных {result.valid}, создано {result.created}.
            {result.errors?.length ? (
              <ul className="error">
                {result.errors.map((e: any) => (
                  <li key={e.row}>
                    Строка {e.row}
                    {e.name ? ` («${e.name}»)` : ''}: {e.messages.join('; ')}
                  </li>
                ))}
              </ul>
            ) : result.dry_run ? (
              <span className="pill good" style={{ marginLeft: 8 }}>ошибок нет — можно импортировать</span>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className="card" style={{ overflowX: 'auto' }}>
        <table>
          <thead>
            <tr>
              <th>ID</th>
              <th>Название</th>
              <th>Статус</th>
              <th>Тип</th>
              <th>Координаты</th>
              <th>UUID / major / minor</th>
              <th>Проверен</th>
              <th>Источник</th>
              <th>Назначение</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((b) => (
              <tr key={b.id}>
                <td>{b.id}</td>
                <td>
                  {b.name}
                  {b.description ? <div className="muted" style={{ fontSize: 12 }}>{b.description}</div> : null}
                </td>
                <td>
                  <span className={`pill ${b.installation_status === 'verified' ? 'good' : b.installation_status === 'virtual_demo' ? 'demo' : b.installation_status === 'inactive' ? 'bad' : ''}`}>{BEACON_STATUS_LABEL[b.installation_status] ?? b.installation_status}</span>
                </td>
                <td>{b.beacon_type}</td>
                <td style={{ fontVariantNumeric: 'tabular-nums' }}>
                  {b.latitude.toFixed(6)}, {b.longitude.toFixed(6)}
                </td>
                <td style={{ fontSize: 12 }}>{b.uuid ? `${b.uuid} / ${b.major} / ${b.minor}` : '— (нет передатчика)'}</td>
                <td>{b.last_verified_at ? new Date(b.last_verified_at).toLocaleDateString('ru-RU') : '—'}</td>
                <td>{b.source}</td>
                <td>{b.purpose}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!rows.length ? <div className="muted">Нет маячков с таким статусом.</div> : null}
      </div>
    </>
  );
}

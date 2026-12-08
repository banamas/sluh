// Moderation of user-reported obstacles: approve -> becomes an obstacle in routing; reject.
import { useEffect, useState } from 'react';
import { api, post } from '../api';
import { RISK, RISK_LABEL } from '../layers';

const TYPE_LABEL: Record<string, string> = {
  construction_barrier: 'Строительное ограждение',
  pit: 'Яма',
  closed_passage: 'Закрытый проход',
  broken_pavement: 'Сломанный тротуар',
  stairs: 'Лестница',
  other: 'Другое',
};

export function Reports() {
  const [rows, setRows] = useState<any[]>([]);
  const [status, setStatus] = useState<string>('pending');
  const [err, setErr] = useState<string | null>(null);
  const [form, setForm] = useState<Record<number, { risk_level: string; warning_radius_m: number; blocks_passage: boolean; valid_days: number; note: string }>>({});

  const load = () =>
    api(`/admin/moderation/reports${status ? `?status=${status}` : ''}`)
      .then(setRows)
      .catch((e) => setErr(e.message));
  useEffect(() => {
    void load();
  }, [status]);

  const f = (id: number) => form[id] ?? { risk_level: 'medium', warning_radius_m: 20, blocks_passage: false, valid_days: 14, note: '' };
  const review = async (id: number, decision: 'approve' | 'reject') => {
    try {
      await post(`/admin/moderation/reports/${id}`, { decision, ...f(id) });
      void load();
    } catch (e: any) {
      setErr(e.message);
    }
  };

  return (
    <>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h1>Сообщения пользователей</h1>
        <div className="row" role="radiogroup" aria-label="Статус">
          {[
            ['pending', 'Ожидают'],
            ['approved', 'Подтверждены'],
            ['rejected', 'Отклонены'],
            ['', 'Все'],
          ].map(([v, l]) => (
            <button key={v} className={status === v ? 'primary' : ''} role="radio" aria-checked={status === v} onClick={() => setStatus(v)}>
              {l}
            </button>
          ))}
        </div>
      </div>
      {err ? <div className="error">{err}</div> : null}
      <div className="card">
        <table>
          <thead>
            <tr>
              <th>Когда</th>
              <th>Что</th>
              <th>Где</th>
              <th>Комментарий</th>
              <th>Решение</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td>{new Date(r.reported_at).toLocaleString('ru-RU')}</td>
                <td>
                  <strong>{TYPE_LABEL[r.report_type] ?? r.report_type}</strong>
                  <div className="muted">#{r.id} · пользователь {r.user_id}</div>
                </td>
                <td>
                  <a href={`https://www.openstreetmap.org/?mlat=${r.lat}&mlon=${r.lon}#map=19/${r.lat}/${r.lon}`} target="_blank" rel="noreferrer">
                    {r.lat.toFixed(5)}, {r.lon.toFixed(5)}
                  </a>
                  <div className="muted">±{Math.round(r.accuracy_m ?? 0)} м</div>
                </td>
                <td>{r.comment ?? <span className="muted">—</span>}</td>
                <td>
                  {r.status === 'pending' ? (
                    <div style={{ display: 'grid', gap: 6, minWidth: 260 }}>
                      <div className="row">
                        <label>
                          Риск
                          <select value={f(r.id).risk_level} onChange={(e) => setForm({ ...form, [r.id]: { ...f(r.id), risk_level: e.target.value } })}>
                            {RISK.filter((x) => x !== 'none').map((x) => (
                              <option key={x} value={x}>
                                {RISK_LABEL[x]}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label>
                          Радиус, м
                          <input type="number" value={f(r.id).warning_radius_m} onChange={(e) => setForm({ ...form, [r.id]: { ...f(r.id), warning_radius_m: Number(e.target.value) } })} />
                        </label>
                        <label>
                          Дней
                          <input type="number" value={f(r.id).valid_days} onChange={(e) => setForm({ ...form, [r.id]: { ...f(r.id), valid_days: Number(e.target.value) } })} />
                        </label>
                      </div>
                      <label className="check">
                        <input type="checkbox" checked={f(r.id).blocks_passage} onChange={(e) => setForm({ ...form, [r.id]: { ...f(r.id), blocks_passage: e.target.checked } })} /> Проход перекрыт
                      </label>
                      <div className="row">
                        <button className="primary" onClick={() => void review(r.id, 'approve')}>
                          Подтвердить
                        </button>
                        <button className="danger" onClick={() => void review(r.id, 'reject')}>
                          Отклонить
                        </button>
                      </div>
                    </div>
                  ) : (
                    <span className={`pill ${r.status === 'approved' ? 'good' : 'bad'}`}>
                      {r.status === 'approved' ? `подтверждено → препятствие #${r.obstacle_id}` : 'отклонено'}
                    </span>
                  )}
                </td>
              </tr>
            ))}
            {!rows.length ? (
              <tr>
                <td colSpan={5} className="muted">
                  Нет сообщений.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </>
  );
}

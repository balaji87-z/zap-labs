// New Project launcher (spec §9.2): describe-it prompt, blank board, or a
// template (fabricator-rule template prominent). Create stays disabled until
// the person has picked a way in. Template fork = new project seeded with the
// template's design JSONB.
import { useEffect, useMemo, useRef, useState } from 'react';
import Dialog from './Dialog';
import DesignThumb from '../thumb';
import { api } from '../api';
import type { Project } from '../api';
import { TEMPLATES, TEMPLATE_CHIPS, cloneSeed } from '../templates';
import { loadTplStars, saveTplStars } from '../prefs';
import { nameFromPrompt } from '../util';

interface Props {
  prefill: string;
  onClose: () => void;
  onCreated: (p: Project) => void;
}

type Pick = { kind: 'blank' } | { kind: 'prompt' } | { kind: 'template'; id: string };
type Tab = 'all' | 'starred' | 'mine';

export default function Launcher({ prefill, onClose, onCreated }: Props) {
  const [prompt, setPrompt] = useState(prefill);
  const [picked, setPicked] = useState<Pick | null>(prefill.trim() ? { kind: 'prompt' } : null);
  const [name, setName] = useState(prefill.trim() ? nameFromPrompt(prefill) : '');
  const [nameTouched, setNameTouched] = useState(false);
  const [tab, setTab] = useState<Tab>('all');
  const [stars, setStars] = useState<Record<string, boolean>>(() => loadTplStars());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const promptRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => { if (prefill.trim()) promptRef.current?.focus(); }, [prefill]);

  const templates = useMemo(() => {
    const list = [...TEMPLATES].sort((a, b) => Number(b.fabricator) - Number(a.fabricator)
      || Number(!!stars[b.id]) - Number(!!stars[a.id]));
    if (tab === 'starred') return list.filter((t) => stars[t.id]);
    if (tab === 'mine') return [];
    return list;
  }, [tab, stars]);

  const pick = (next: Pick, autoName: string) => {
    setPicked(next);
    setError('');
    if (!nameTouched) setName(autoName);
  };

  const onPrompt = (v: string) => {
    setPrompt(v);
    if (v.trim()) pick({ kind: 'prompt' }, nameFromPrompt(v));
    else if (picked?.kind === 'prompt') setPicked(null);
  };

  const toggleStar = (id: string) => {
    setStars((s) => {
      const next = { ...s, [id]: !s[id] };
      if (!next[id]) delete next[id];
      saveTplStars(next);
      return next;
    });
  };

  const canCreate = !!picked && !!name.trim() && !busy;

  const create = async () => {
    if (!picked || !name.trim()) return;
    setBusy(true);
    setError('');
    try {
      const body: any = { name: name.trim(), mode: 'manual', design: {} };
      if (picked.kind === 'prompt') {
        body.mode = 'ai_assisted';
        body.description = prompt.trim();
        body.design = { components: [], nets: [], meta: { prompt: prompt.trim() } };
      } else if (picked.kind === 'template') {
        const tpl = TEMPLATES.find((t) => t.id === picked.id);
        if (tpl) body.design = cloneSeed(tpl);
      }
      const { project } = await api.create(body);
      onCreated(project);
    } catch (e: any) {
      setError(e?.message || 'Could not create the project.');
      setBusy(false);
    }
  };

  return (
    <Dialog title="New project" onClose={onClose} size="l"
      footer={(
        <>
          <label className="launcher-name">
            <span className="field-label">Name</span>
            <input className="input" value={name} placeholder="Untitled board"
              onChange={(e) => { setName(e.target.value); setNameTouched(true); }} />
          </label>
          <span className="launcher-foot-spacer" />
          <button className="btn btn-ghost" type="button" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="btn btn-primary" type="button" onClick={create} disabled={!canCreate}>
            {busy ? 'Creating…' : 'Create project'}
          </button>
        </>
      )}
    >
      <div className="launcher-grid">
        <section className="launcher-describe">
          <span className="field-label">Describe it</span>
          <textarea
            ref={promptRef}
            className="textarea"
            rows={2}
            placeholder="Two-layer sensor node for a cold-storage room — ESP32, DHT22, 3.3 V rail…"
            value={prompt}
            onChange={(e) => onPrompt(e.target.value)}
            aria-label="Describe the board you want"
          />
          <div className="launcher-chips">
            {TEMPLATE_CHIPS.map((chip) => (
              <button key={chip} type="button" className="chip chip-filter" onClick={() => onPrompt(chip)}>
                {chip}
              </button>
            ))}
          </div>
          <p className="launcher-hint">A sentence becomes a draft schematic you approve, step by step.</p>
        </section>

        <section className="launcher-start">
          <div className="launcher-start-head">
            <span className="field-label">Or start from</span>
            <div className="seg" role="tablist" aria-label="Template filter">
              {(['all', 'starred', 'mine'] as Tab[]).map((t) => (
                <button key={t} type="button" role="tab" aria-selected={tab === t}
                  onClick={() => setTab(t)}>
                  {t === 'all' ? 'All' : t === 'starred' ? 'Starred' : 'Mine'}
                </button>
              ))}
            </div>
          </div>

          {tab === 'mine' ? (
            <p className="sr-empty">Your templates will sit here once “save as template” ships.</p>
          ) : (
            <div className="tpl-grid" role="list">
              <button
                type="button" role="listitem"
                className={`tpl-card${picked?.kind === 'blank' ? ' picked' : ''}`}
                aria-pressed={picked?.kind === 'blank'}
                onClick={() => pick({ kind: 'blank' }, 'Untitled board')}
              >
                <svg className="thumb tpl-blank" viewBox="0 0 120 76" aria-hidden="true">
                  <path d="M18 38 H60 M60 38 L84 22 M60 38 L84 54" className="thumb-net" />
                  <circle cx="18" cy="38" r="2.4" className="thumb-pad" />
                  <circle cx="84" cy="22" r="2.4" className="thumb-pad" />
                  <circle cx="84" cy="54" r="2.4" className="thumb-pad" />
                </svg>
                <span className="tpl-name">Blank board</span>
                <span className="tpl-blurb">An empty schematic sheet. No seed, no rules — all yours.</span>
              </button>

              {templates.map((t) => (
                <button
                  key={t.id} type="button" role="listitem"
                  className={`tpl-card${picked?.kind === 'template' && picked.id === t.id ? ' picked' : ''}${t.fabricator ? ' fabricator' : ''}`}
                  aria-pressed={picked?.kind === 'template' && picked.id === t.id}
                  onClick={() => pick({ kind: 'template', id: t.id }, t.name)}
                >
                  <DesignThumb design={t.design} seed={t.id} />
                  <span className="tpl-name">
                    {t.name}
                    <span
                      className={`tpl-star${stars[t.id] ? ' on' : ''}`}
                      role="button" tabIndex={0}
                      aria-label={stars[t.id] ? `Unstar ${t.name}` : `Star ${t.name}`}
                      aria-pressed={!!stars[t.id]}
                      onClick={(e) => { e.stopPropagation(); toggleStar(t.id); }}
                      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); toggleStar(t.id); } }}
                    >
                      <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"
                        fill={stars[t.id] ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round">
                        <path d="m12 3 2.7 5.5 6 .9-4.4 4.3 1 6-5.3-2.8L6.7 19.7l1-6L3.3 9.4l6-.9Z" />
                      </svg>
                    </span>
                  </span>
                  <span className="tpl-blurb">{t.blurb}</span>
                  {t.fabricator ? <span className="chip c-chip-sm tpl-tag">fabricator rules</span> : null}
                </button>
              ))}
              {templates.length === 0 && <p className="sr-empty">No starred templates yet — star one to see it here.</p>}
            </div>
          )}
        </section>
      </div>

      {error && <p className="inline-alert danger" role="alert">{error}</p>}
    </Dialog>
  );
}

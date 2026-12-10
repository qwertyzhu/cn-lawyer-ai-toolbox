import React, { useEffect, useMemo, useState } from 'react';
import {
  BookOpen,
  Check,
  CheckSquare,
  Cloud,
  Copy,
  Download,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Star,
  Trash2,
  WifiOff,
} from 'lucide-react';
import { ImaCloudLibraryPanel } from '../components/ImaCloudLibraryPanel';
import { useToolbox } from '../context/ToolboxContext';
import { PRACTICE_CHECKLISTS } from '../data/checklists';
import { LEGAL_DATA_MANIFEST, OFFLINE_LAW_ARTICLE_COUNT } from '../data/legalDataManifest';
import { copyToClipboard } from '../lib/clipboard';
import { CORPUS_STALE_AFTER_DAYS, corpusAgeDays } from '../lib/corpusUpdate.ts';
import { bookTitle, searchStatuteEntriesDetailed } from '../lib/statuteSearch';
import {
  buildStatuteItemsFromCorpus,
  FLK_HOME,
  checkLawCorpusUpdate,
  getCachedLawCorpus,
  getLawCorpusState,
  lawStatusLabel,
  loadLawCorpus,
  onLawCorpusChange,
  resolveDocStatuses,
  type LawsCorpusPayload,
  type UnifiedLawHit,
  sourceLabel,
} from '../lib/lawCorpus';
import type { ChecklistInstance } from '../types/toolbox';

type ScopeFilter =
  | 'all'
  | 'civil'
  | 'labor'
  | 'company'
  | 'ip'
  | 'procedure'
  | 'criminal'
  | 'admin'
  | 'interp'
  | 'starred';

const SCOPE_PATTERNS: Partial<Record<ScopeFilter, RegExp>> = {
  labor: /劳动|社会保险|工伤|农民工|劳务派遣|年休假|女职工/,
  company: /公司|合伙企业|企业破产|破产法|证券|票据|保险法|市场主体|外商投资/,
  ip: /著作权|商标|专利|反不正当竞争|知识产权|网络侵害|人脸识别|个人信息|电子商务/,
  procedure: /民事诉讼|证据|仲裁法|仲裁司法审查|执行|保全|查封|追加当事人|诉讼费用|拍卖|失信|限制消费|财产调查/,
  criminal: /刑法|刑事|犯罪|治安管理处罚/,
  admin: /行政|政府信息公开|国家赔偿|房屋征收/,
};


export const LawsAndChecklistsTab: React.FC = () => {
  const {
    lawsInitialQuery,
    lawsSubView,
    lawsChecklistId,
    starredLaws,
    toggleStarLaw,
    checklists,
    setChecklists,
    sendToAi,
    showToast,
  } = useToolbox();

  const [subTab, setSubTab] = useState<'statutes' | 'ima_cloud' | 'checklists'>(lawsSubView);
  const [corpus, setCorpus] = useState<LawsCorpusPayload | null>(getCachedLawCorpus);
  const [loading, setLoading] = useState(!getCachedLawCorpus());
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [query, setQuery] = useState(lawsInitialQuery || '');
  const [scope, setScope] = useState<ScopeFilter>('all');
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [showCatalog, setShowCatalog] = useState(false);
  const [corpusState, setCorpusState] = useState(getLawCorpusState);
  const [checkingUpdate, setCheckingUpdate] = useState(false);

  // Interactive Checklists State
  const [selectedTemplateId, setSelectedTemplateId] = useState(PRACTICE_CHECKLISTS[0].id);
  const [newCaseLabel, setNewCaseLabel] = useState('');
  const [activeInstanceId, setActiveInstanceId] = useState<string>('');

  useEffect(() => {
    setSubTab(lawsSubView);
  }, [lawsSubView]);

  useEffect(() => {
    if (lawsChecklistId && PRACTICE_CHECKLISTS.some((c) => c.id === lawsChecklistId)) {
      setSelectedTemplateId(lawsChecklistId);
    }
  }, [lawsChecklistId]);

  useEffect(() => {
    if (lawsInitialQuery && lawsSubView !== 'ima_cloud') {
      setQuery(lawsInitialQuery);
      setSubTab('statutes');
    }
  }, [lawsInitialQuery, lawsSubView]);

  useEffect(() => {
    if (getCachedLawCorpus()) {
      setLoadError(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    loadLawCorpus(import.meta.env.BASE_URL)
      .then((data) => {
        if (!cancelled) {
          setCorpus(data);
          setCorpusState(getLawCorpusState());
          setLoadError(null);
          setLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setLoadError('离线法典语料包尚未缓存完成或网络读取失败，请检查网络后点击重试。');
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [reloadNonce]);

  useEffect(
    () =>
      onLawCorpusChange((data) => {
        setCorpus(data);
        setCorpusState(getLawCorpusState());
      }),
    []
  );

  const corpusAge = corpusAgeDays(corpus?.dataAsOf);
  const corpusStale = corpusAge !== null && corpusAge > CORPUS_STALE_AFTER_DAYS;
  const corpusFellBack = corpusState?.source === 'fallback';

  const runCorpusUpdateCheck = async () => {
    setCheckingUpdate(true);
    try {
      const { updated, state } = await checkLawCorpusUpdate(import.meta.env.BASE_URL);
      const asOf = getCachedLawCorpus()?.dataAsOf || '';
      setCorpusState(state);
      if (updated) showToast(`离线法规库已更新到 ${asOf} 版本`);
      else if (state.source === 'fallback') showToast(`更新未通过校验（${state.error}），继续使用 ${asOf} 版本`);
      else if (state.source === 'latest') showToast(`已是最新版本（${asOf}）`);
      else showToast('暂时连不上更新服务器，继续使用本机已校验的版本');
    } catch {
      showToast('检查更新失败，请稍后重试');
    } finally {
      setCheckingUpdate(false);
    }
  };

  const allEntries = useMemo<UnifiedLawHit[]>(
    () => (corpus ? buildStatuteItemsFromCorpus(corpus) : []),
    [corpus]
  );
  const totalArticles = corpus?.totalArticles || OFFLINE_LAW_ARTICLE_COUNT;
  const scopeCounts = useMemo(() => {
    const counts: Partial<Record<ScopeFilter, number>> = { civil: 0, interp: 0 };
    for (const e of allEntries) {
      if (e.status === 'pending') continue;
      if (e.lawTitle === '民法典') counts.civil = (counts.civil || 0) + 1;
      else if (/解释|规定/.test(e.fullLawTitle)) counts.interp = (counts.interp || 0) + 1;
      for (const [id, re] of Object.entries(SCOPE_PATTERNS)) {
        if (re!.test(e.fullLawTitle)) counts[id as ScopeFilter] = (counts[id as ScopeFilter] || 0) + 1;
      }
    }
    return counts;
  }, [allEntries]);

  const statuteSearchResult = useMemo(() => {
    const q = query.trim();

    const matchScope = (item: UnifiedLawHit): boolean => {
      if (scope === 'starred') return starredLaws.includes(item.key);
      if (scope === 'civil') return item.lawTitle === '民法典';
      if (scope === 'interp') {
        return /解释|规定/.test(item.fullLawTitle) && item.lawTitle !== '民法典';
      }
      const re = SCOPE_PATTERNS[scope];
      if (re) return re.test(item.fullLawTitle);
      return true;
    };

    const scoped = allEntries.filter(matchScope);

    const blank = { uncollectedLawNotice: '', clauseNotice: '', versionNotice: '', suggestions: [] as string[] };
    if (!q) {
      if (scope === 'starred') {
        return { hits: scoped, ...blank };
      }
      const hotKeys = new Set([
        'civil:585',
        'civil:577',
        'civil:561',
        'civil:563',
        'civil:1195',
        'civil:188',
        'civil:203',
        'law_copyright_2020:10',
        'law_copyright_2020:54',
        'law_labor_contract:39',
        'law_labor_contract:47',
        'law_labor_contract:87',
      ]);
      const hot = scoped.filter((x) => hotKeys.has(x.key));
      return {
        hits: hot.length > 0 ? hot : scoped.filter((x) => x.status !== 'pending').slice(0, 30),
        ...blank,
      };
    }

    return searchStatuteEntriesDetailed(scoped, q, 50);
  }, [allEntries, query, scope, starredLaws]);
  const filteredStatutes = statuteSearchResult.hits;

  // Checklist Helpers
  const currentTemplate =
    PRACTICE_CHECKLISTS.find((c) => c.id === selectedTemplateId) || PRACTICE_CHECKLISTS[0];
  const templateInstances = checklists.filter((c) => c.templateId === currentTemplate.id);

  useEffect(() => {
    if (templateInstances.length > 0 && !templateInstances.some((i) => i.id === activeInstanceId)) {
      setActiveInstanceId(templateInstances[0].id);
    }
  }, [templateInstances, activeInstanceId]);

  const currentInstance: ChecklistInstance | null =
    templateInstances.find((i) => i.id === activeInstanceId) || null;

  const createInstance = () => {
    const label = newCaseLabel.trim() || `${currentTemplate.tag} · ${new Date().toLocaleDateString('zh-CN')}`;
    const inst: ChecklistInstance = {
      id: `chk-${Date.now()}`,
      templateId: currentTemplate.id,
      caseLabel: label,
      checkedKeys: [],
      updatedAt: new Date().toISOString(),
    };
    setChecklists([inst, ...checklists]);
    setActiveInstanceId(inst.id);
    setNewCaseLabel('');
    showToast(`已新建案件核查卡「${label}」`);
  };

  const toggleChecklistItem = (itemKey: string) => {
    if (!currentInstance) {
      const inst: ChecklistInstance = {
        id: `chk-${Date.now()}`,
        templateId: currentTemplate.id,
        caseLabel: `${currentTemplate.tag}（默认案件）`,
        checkedKeys: [itemKey],
        updatedAt: new Date().toISOString(),
      };
      setChecklists([inst, ...checklists]);
      setActiveInstanceId(inst.id);
      return;
    }
    const exists = currentInstance.checkedKeys.includes(itemKey);
    const nextKeys = exists
      ? currentInstance.checkedKeys.filter((k) => k !== itemKey)
      : [...currentInstance.checkedKeys, itemKey];
    setChecklists(
      checklists.map((c) =>
        c.id === currentInstance.id
          ? { ...c, checkedKeys: nextKeys, updatedAt: new Date().toISOString() }
          : c
      )
    );
  };

  const copyMissingChecklistItems = async () => {
    const checkedSet = new Set(currentInstance?.checkedKeys || []);
    const missing: string[] = [];
    currentTemplate.sections.forEach((sec, sIdx) => {
      sec.items.forEach((it, iIdx) => {
        if (!checkedSet.has(`${sIdx}-${iIdx}`)) {
          missing.push(`${missing.length + 1}. ${it}`);
        }
      });
    });

    const msg =
      missing.length === 0
        ? `【${currentTemplate.title}】全部核查项均已齐备！`
        : [
            `您好，就「${currentInstance?.caseLabel || currentTemplate.title}」事项，经初步核对现有材料，尚有以下几项材料/合规事项需进一步补充确认：`,
            ...missing,
            `请您抽空协助核实提供，以便我们推进下一步法律工作。`,
          ].join('\n');

    await copyToClipboard(msg);
    showToast('已复制《待补充材料催收清单》，可直接粘贴发给当事人');
  };

  const copyCitation = async (hit: UnifiedLawHit, withVerificationMeta = false) => {
    const asOf = corpus?.dataAsOf || LEGAL_DATA_MANIFEST.lawsOffline.asOf;
    const docNoPrefix = hit.breadcrumb ? `（${hit.breadcrumb}）` : '';
    const statusNote = hit.status && hit.status !== 'current' ? `【${lawStatusLabel(hit.status, hit.effectiveFrom)}】` : '';
    const citeTitle =
      hit.lawTitle.startsWith(hit.fullLawTitle) && hit.lawTitle.length > hit.fullLawTitle.length ? hit.lawTitle : hit.fullLawTitle;
    const full = withVerificationMeta
      ? `${bookTitle(citeTitle)}${statusNote}${hit.articleLabel}${docNoPrefix}：\n${hit.text}\n${hit.status === 'amended' && hit.note ? `【注意】${hit.note}\n` : ''}—— 离线语料核验截至 ${asOf}，正式提交前请核对${sourceLabel(hit.sourceUrl)} ${hit.sourceUrl || FLK_HOME} 现行有效文本`
      : `${bookTitle(hit.fullLawTitle)}${hit.articleLabel}：\n${hit.text}`;
    await copyToClipboard(full);
    setCopiedKey(withVerificationMeta ? `${hit.key}:meta` : hit.key);
    showToast(
      withVerificationMeta
        ? `已复制${bookTitle(hit.lawTitle)}${hit.articleLabel}规范引注（含文号与官方核验源）`
        : `已复制${bookTitle(hit.lawTitle)}${hit.articleLabel}原文`
    );
    setTimeout(() => setCopiedKey(null), 1800);
  };

  return (
    <div className="py-5 sm:py-8 px-4 sm:px-6 mx-auto max-w-6xl">
      {/* Top 3-Way Sub-View Switcher: Offline Laws | Online IMA Case & Law Cloud | Interactive Checklists */}
      <div className="grid grid-cols-3 rounded-lg border border-[#DED8CC] bg-white p-1 gap-1">
        <button
          type="button"
          onClick={() => setSubTab('statutes')}
          className={`flex items-center justify-center gap-1 rounded-md py-2.5 px-1 text-[11px] sm:text-sm font-bold transition-colors ${
            subTab === 'statutes'
              ? 'bg-[#0E223D] text-[#F6F4EF]'
              : 'text-slate-600 hover:text-[#11151C]'
          }`}
        >
          <BookOpen className="h-3.5 w-3.5 sm:h-4 sm:w-4 text-[#D1B27A] flex-none" />
          <span className="whitespace-nowrap">离线法规({totalArticles})</span>
        </button>
        <button
          type="button"
          onClick={() => setSubTab('ima_cloud')}
          className={`flex items-center justify-center gap-1 rounded-md py-2.5 px-1 text-[11px] sm:text-sm font-bold transition-colors ${
            subTab === 'ima_cloud'
              ? 'bg-[#0E223D] text-[#F6F4EF]'
              : 'text-slate-600 hover:text-[#11151C]'
          }`}
        >
          <Cloud className="h-3.5 w-3.5 sm:h-4 sm:w-4 text-[#D1B27A] flex-none" />
          <span className="whitespace-nowrap">IMA案例法规库</span>
        </button>
        <button
          type="button"
          onClick={() => setSubTab('checklists')}
          className={`flex items-center justify-center gap-1 rounded-md py-2.5 px-1 text-[11px] sm:text-sm font-bold transition-colors ${
            subTab === 'checklists'
              ? 'bg-[#0E223D] text-[#F6F4EF]'
              : 'text-slate-600 hover:text-[#11151C]'
          }`}
        >
          <CheckSquare className="h-3.5 w-3.5 sm:h-4 sm:w-4 text-[#D1B27A] flex-none" />
          <span className="whitespace-nowrap">核对清单({PRACTICE_CHECKLISTS.length})</span>
        </button>
      </div>

      {subTab === 'ima_cloud' ? (
        <div className="mt-5">
          <ImaCloudLibraryPanel
            initialQuery={lawsSubView === 'ima_cloud' ? lawsInitialQuery : ''}
            offlineStatutes={allEntries}
            onSwitchToOffline={() => setSubTab('statutes')}
          />
        </div>
      ) : subTab === 'statutes' ? (
        <div className="mt-5 space-y-4">
          {/* Search & Scope Bar (Compact Mobile-First Header) */}
          <div className="rounded-xl border border-[#DED8CC] bg-white p-4 sm:p-5 shadow-xs">
            <div className="mb-2.5 space-y-1">
              <div className="flex items-center justify-between gap-2">
                <h1 className="font-display text-base sm:text-lg font-bold text-[#11151C]">
                  离线法条检索
                </h1>
                <span
                  className={`flex-none inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                    corpusStale || corpusFellBack ? 'bg-amber-100 text-amber-900' : 'bg-emerald-950/10 text-emerald-900'
                  }`}
                >
                  <WifiOff className={`h-3 w-3 ${corpusStale || corpusFellBack ? 'text-amber-700' : 'text-emerald-700'}`} /> 语料截至{' '}
                  {corpus?.dataAsOf || LEGAL_DATA_MANIFEST.lawsOffline.asOf}
                </span>
              </div>
              <p className="text-[11px] leading-4 text-slate-500">
                内置 {totalArticles.toLocaleString('en-US')} 条 · {(corpus?.docCount || 0) + 1}{' '}
                部：民法典 · 劳动 · 公司商事 · 知产 · 民刑行诉讼与执行 · 核心司法解释（断网可用）
                {corpus && (
                  <button
                    type="button"
                    onClick={() => setShowCatalog((v) => !v)}
                    aria-expanded={showCatalog}
                    className="ml-1.5 font-semibold text-[#9A773E] underline-offset-2 hover:underline"
                  >
                    {showCatalog ? '收起收录清单' : '查看收录清单'}
                  </button>
                )}
                {corpus && (
                  <button
                    type="button"
                    onClick={runCorpusUpdateCheck}
                    disabled={checkingUpdate}
                    className="ml-1.5 inline-flex items-center gap-0.5 font-semibold text-[#9A773E] underline-offset-2 hover:underline disabled:opacity-60"
                  >
                    <RefreshCw className={`h-3 w-3 ${checkingUpdate ? 'animate-spin' : ''}`} />
                    {checkingUpdate ? '正在检查…' : '检查更新'}
                  </button>
                )}
              </p>
              {corpus && (corpusFellBack || corpusStale) && (
                <p role="status" className="rounded-md border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] leading-4 text-amber-900">
                  {corpusFellBack
                    ? `最新法规包未通过校验（${corpusState?.error || '下载失败'}），已继续使用 ${corpus.dataAsOf} 版本，原有数据未受影响。`
                    : `离线法规库已 ${corpusAge} 天未更新，近期新法和修改可能尚未收录，引用前请核对官方文本。`}
                </p>
              )}
              {showCatalog && corpus && <CorpusCatalog corpus={corpus} />}
            </div>

            <div className="relative">
              <Search className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="输入 585、民法典第585条、民法典第五百八十五条，或搜关键词（如违约金调减）…"
                className="w-full rounded-lg border border-[#D8D1C3] bg-[#FAF9F6] pl-10 pr-4 py-2.5 text-xs sm:text-sm text-[#11151C] focus:border-[#0E223D] focus:bg-white focus:outline-none"
              />
            </div>

            <div className="mt-3 flex gap-1.5 overflow-x-auto pb-1 no-scrollbar">
              {(
                [
                  ['all', `全部法规 (${totalArticles}条)`],
                  ['civil', `民法典 (${scopeCounts.civil || 0}条)`],
                  ['labor', `劳动社保 (${scopeCounts.labor || 0})`],
                  ['company', `公司商事 (${scopeCounts.company || 0})`],
                  ['ip', `知产/数据 (${scopeCounts.ip || 0})`],
                  ['procedure', `民诉/仲裁/执行 (${scopeCounts.procedure || 0})`],
                  ['criminal', `刑事 (${scopeCounts.criminal || 0})`],
                  ['admin', `行政 (${scopeCounts.admin || 0})`],
                  ['interp', `司法解释 (${scopeCounts.interp || 0})`],
                  ['starred', `⭐ 常看法条收藏 (${starredLaws.length})`],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setScope(id)}
                  className={`flex-none rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                    scope === id
                      ? 'border-[#0E223D] bg-[#0E223D] text-white'
                      : 'border-[#DED8CC] bg-[#FAF9F6] text-slate-600 hover:border-[#0E223D]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {/* Quick Jump Chips */}
            <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
              <span>庭审高频速跳：</span>
              {[
                ['585', '违约金调减(585)'],
                ['561', '债之冲抵(561)'],
                ['563', '法定解除(563)'],
                ['1195', '避风港通知删除(1195)'],
                ['信息网络传播权', '信息网络传播权'],
                ['法定赔偿', '知产法定赔偿'],
                ['劳动合同法第47条', '经济补偿(劳合47)'],
              ].map(([qVal, label]) => (
                <button
                  key={qVal}
                  type="button"
                  onClick={() => {
                    setScope('all');
                    setQuery(qVal);
                  }}
                  className="rounded bg-[#F3ECE0] px-2 py-0.5 font-medium text-[#7A5922] hover:bg-[#E7DBC6]"
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {/* Results List */}
          {statuteSearchResult.versionNotice && (
            <div className="rounded-lg border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-950">
              <strong>版本提示：</strong>
              {statuteSearchResult.versionNotice}
            </div>
          )}
          {statuteSearchResult.clauseNotice && (
            <div className="rounded-lg border border-sky-200 bg-sky-50 px-3.5 py-2.5 text-xs text-sky-950">
              <strong>款项定位提示：</strong>
              {statuteSearchResult.clauseNotice}
            </div>
          )}

          {loading ? (
            <div className="py-12 text-center text-xs text-slate-500">正在加载离线法典语料包…</div>
          ) : loadError ? (
            <div className="rounded-lg border border-amber-300 bg-amber-50 p-6 text-center text-xs text-amber-950 space-y-2.5">
              <div className="font-bold text-sm">{loadError}</div>
              <button
                type="button"
                onClick={() => setReloadNonce((n) => n + 1)}
                className="rounded bg-[#0E223D] px-4 py-2 font-bold text-white"
              >
                重新加载离线法规语料包
              </button>
            </div>
          ) : statuteSearchResult.uncollectedLawNotice ? (
            <div className="rounded-lg border border-amber-300 bg-amber-50 p-5 text-xs text-amber-950 space-y-3">
              <div className="font-bold text-sm text-amber-900">
                未以母法静默替代 · 离线库未收录该单行法/司法解释
              </div>
              <p className="leading-6">{statuteSearchResult.uncollectedLawNotice}</p>
              {statuteSearchResult.suggestions.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span>已收录的相近法规：</span>
                  {statuteSearchResult.suggestions.map((title) => (
                    <button
                      key={title}
                      type="button"
                      onClick={() => {
                        const art = query.match(/第\s*([0-9]{1,4}|[零〇一二两三四五六七八九十百千]{1,10})\s*条/);
                        setScope('all');
                        setQuery(art ? `${title}${art[0]}` : title);
                      }}
                      className="rounded border border-amber-300 bg-white px-2 py-0.5 font-medium text-amber-950 hover:bg-amber-100"
                    >
                      {title}
                    </button>
                  ))}
                </div>
              )}
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setSubTab('ima_cloud')}
                  className="rounded bg-[#0E223D] px-3 py-1.5 font-bold text-white"
                >
                  切换至「IMA案例法规库」检索
                </button>
                <a
                  href="https://flk.npc.gov.cn/"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="rounded border border-amber-400 bg-white px-3 py-1.5 font-semibold text-amber-950 hover:bg-amber-100"
                >
                  打开国家法律法规数据库 →
                </a>
              </div>
            </div>
          ) : filteredStatutes.length === 0 ? (
            <div className="rounded-lg border border-[#DED8CC] bg-white py-10 text-center text-xs text-slate-500">
              内置语料库已就绪，但未匹配到“{query.trim()}”
              {scope !== 'all' ? '（当前仅在所选分类内检索）' : ''}，请尝试
              {scope !== 'all' ? (
                <button
                  type="button"
                  onClick={() => setScope('all')}
                  className="mx-1 font-semibold text-[#0E223D] underline"
                >
                  切换到全部法规
                </button>
              ) : (
                '换用条文原文中的措辞或'
              )}
              精简关键词。
            </div>
          ) : (
            <div className="space-y-3">
              {filteredStatutes.map((hit) => {
                const isStarred = starredLaws.includes(hit.key);
                const isExpanded = expandedKey === hit.key;
                const hasExtras =
                  (hit.interpRefs && hit.interpRefs.length > 0) ||
                  (hit.litTips && hit.litTips.length > 0) ||
                  (hit.nonLitTips && hit.nonLitTips.length > 0);

                return (
                  <article
                    key={hit.key}
                    className="rounded-lg border border-[#DED8CC] bg-white p-4 sm:p-5 shadow-[0_1px_2px_rgba(17,21,28,0.03)]"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="rounded bg-[#0E223D] px-2 py-0.5 text-[11px] font-semibold text-[#D1B27A]">
                            {hit.lawTitle}
                          </span>
                          {hit.status && hit.status !== 'current' && (
                            <span className="rounded border border-amber-400 bg-amber-50 px-1.5 py-0.5 text-[10px] font-bold text-amber-900">
                              {lawStatusLabel(hit.status, hit.effectiveFrom)}
                            </span>
                          )}
                          <span className="font-display text-base font-bold text-[#11151C]">
                            {hit.articleLabel}
                          </span>
                          {hit.summary && (
                            <span className="text-xs font-semibold text-[#9A773E]">
                              〔{hit.summary}〕
                            </span>
                          )}
                        </div>
                        {hit.breadcrumb && (
                          <div className="mt-1 text-[11px] text-slate-400">
                            {hit.breadcrumb} ·{' '}
                            {hit.status !== 'pending' && hit.effectiveFrom && hit.lawTitle !== '民法典' && (
                              <>{lawStatusLabel(hit.status, hit.effectiveFrom)} · </>
                            )}
                            <a
                              href={hit.sourceUrl || FLK_HOME}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="underline hover:text-[#0E223D]"
                            >
                              {sourceLabel(hit.sourceUrl)}核对原文
                            </a>
                          </div>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => toggleStarLaw(hit.key)}
                          className={`rounded border p-1.5 transition-colors ${
                            isStarred
                              ? 'border-[#B89254] bg-[#F3ECE0] text-[#9A773E]'
                              : 'border-[#DED8CC] bg-white text-slate-400 hover:text-[#9A773E]'
                          }`}
                          title="收藏法条"
                        >
                          <Star className={`h-3.5 w-3.5 ${isStarred ? 'fill-current' : ''}`} />
                        </button>

                        <button
                          type="button"
                          onClick={() => copyCitation(hit, false)}
                          className="inline-flex items-center gap-1 rounded border border-[#D8D1C3] bg-[#FAF9F6] px-2.5 py-1 text-xs font-semibold text-[#11151C] hover:border-[#0E223D]"
                        >
                          {copiedKey === hit.key ? (
                            <>
                              <Check className="h-3 w-3 text-emerald-600" /> 已复制
                            </>
                          ) : (
                            <>
                              <Copy className="h-3 w-3" /> 复制引文
                            </>
                          )}
                        </button>

                        <button
                          type="button"
                          onClick={() => copyCitation(hit, true)}
                          className="inline-flex items-center gap-1 rounded border border-[#D8D1C3] bg-white px-2 py-1 text-[11px] font-medium text-slate-600 hover:border-[#0E223D] hover:text-[#0E223D]"
                          title="附带发布文号、离线核验日期与国家法律法规数据库核验链接一并复制"
                        >
                          {copiedKey === `${hit.key}:meta` ? '已含源复制' : '规范引注'}
                        </button>

                        <button
                          type="button"
                          onClick={() =>
                            sendToAi(
                              'legal-sandbox',
                              `${bookTitle(hit.lawTitle)}${hit.articleLabel}`,
                              `请围绕以下经核实的法条原文，分析其在诉讼实务中的适用要件与抗辩要点：\n\n${bookTitle(hit.fullLawTitle)}${hit.articleLabel}：\n${hit.text}`
                            )
                          }
                          className="inline-flex items-center gap-1 rounded bg-[#0E223D] px-2.5 py-1 text-xs font-semibold text-[#F6F4EF]"
                        >
                          <Sparkles className="h-3 w-3 text-[#D1B27A]" /> 送AI研判
                        </button>
                      </div>
                    </div>

                    {hit.note && (
                      <p className="mt-2 rounded border border-amber-200 bg-amber-50/70 px-2.5 py-1.5 text-[11px] leading-5 text-amber-950">
                        {hit.note}
                      </p>
                    )}

                    <p className="mt-3 whitespace-pre-line text-xs sm:text-[14px] leading-7 text-[#1B212B]">
                      {hit.text}
                    </p>

                    {hasExtras && (
                      <div className="mt-3 pt-2.5 border-t border-[#EFECE5]">
                        <button
                          type="button"
                          onClick={() => setExpandedKey(isExpanded ? null : hit.key)}
                          className="text-xs font-semibold text-[#0E223D] hover:text-[#9A773E]"
                        >
                          {isExpanded
                            ? '收起配套司法解释与诉辩实务提示 ▲'
                            : `展开配套司法解释 (${hit.interpRefs?.length || 0}) 与诉辩实务提示 ▼`}
                        </button>

                        {isExpanded && (
                          <div className="mt-3 space-y-3 rounded-md bg-[#FAF9F6] p-3.5 text-xs">
                            {hit.litTips && hit.litTips.length > 0 && (
                              <div>
                                <div className="font-bold text-[#0E223D] mb-1">诉讼请求与抗辩要点：</div>
                                <ul className="list-disc pl-4 space-y-1 text-slate-700">
                                  {hit.litTips.map((t, idx) => (
                                    <li key={idx}>{t}</li>
                                  ))}
                                </ul>
                              </div>
                            )}
                            {hit.nonLitTips && hit.nonLitTips.length > 0 && (
                              <div>
                                <div className="font-bold text-[#0E223D] mb-1">非诉审查与风控提示：</div>
                                <ul className="list-disc pl-4 space-y-1 text-slate-700">
                                  {hit.nonLitTips.map((t, idx) => (
                                    <li key={idx}>{t}</li>
                                  ))}
                                </ul>
                              </div>
                            )}
                            {hit.interpRefs && hit.interpRefs.length > 0 && (
                              <div>
                                <div className="font-bold text-[#9A773E] mb-1">同屏挂载司法解释：</div>
                                <div className="space-y-2">
                                  {hit.interpRefs.map((ref, idx) => (
                                    <div key={idx} className="rounded bg-white p-2.5 border border-[#EAE5DA]">
                                      <span className="font-bold text-[#11151C]">
                                        {bookTitle(ref.docTitle)}{ref.label}：
                                      </span>
                                      <span className="text-slate-600">{ref.snippet}</span>
                                    </div>
                                  ))}
                                </div>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        /* Sub-View 2: Interactive Multi-Case Checklists */
        <div className="mt-5 grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Template Picker */}
          <div className="lg:col-span-4 space-y-2.5">
            {PRACTICE_CHECKLISTS.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                onClick={() => setSelectedTemplateId(tpl.id)}
                className={`w-full text-left rounded-lg border p-3.5 transition-colors ${
                  tpl.id === currentTemplate.id
                    ? 'border-[#0E223D] bg-[#0E223D] text-white'
                    : 'border-[#DED8CC] bg-white text-[#11151C] hover:border-[#B89254]'
                }`}
              >
                <div
                  className={`text-[10px] font-semibold uppercase tracking-wider ${
                    tpl.id === currentTemplate.id ? 'text-[#D1B27A]' : 'text-[#9A773E]'
                  }`}
                >
                  {tpl.tag}
                </div>
                <div className="mt-1 font-display text-sm font-bold">{tpl.title}</div>
              </button>
            ))}
          </div>

          {/* Active Checklist Card */}
          <div className="lg:col-span-8 rounded-lg border border-[#DED8CC] bg-white p-4 sm:p-6 space-y-4">
            <div>
              <h2 className="font-display text-lg sm:text-xl font-bold text-[#11151C]">
                {currentTemplate.title}
              </h2>
              <p className="mt-1 text-xs text-slate-600">{currentTemplate.subtitle}</p>
            </div>

            {/* Case Instance Bar */}
            <div className="rounded-md bg-[#FAF9F6] border border-[#EAE5DA] p-3 space-y-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={newCaseLabel}
                  onChange={(e) => setNewCaseLabel(e.target.value)}
                  placeholder="输入案件/客户名称新建独立勾选卡（如：某公司买卖合同纠纷案）"
                  className="flex-1 min-w-[200px] rounded border border-[#D8D1C3] bg-white px-3 py-1.5 text-xs"
                />
                <button
                  type="button"
                  onClick={createInstance}
                  className="inline-flex items-center gap-1 rounded bg-[#0E223D] px-3 py-1.5 text-xs font-semibold text-white"
                >
                  <Plus className="h-3.5 w-3.5 text-[#D1B27A]" /> 新建分案核查卡
                </button>
              </div>

              {templateInstances.length > 0 && (
                <div className="flex items-center gap-1.5 overflow-x-auto pt-1 no-scrollbar">
                  {templateInstances.map((inst) => (
                    <button
                      key={inst.id}
                      type="button"
                      onClick={() => setActiveInstanceId(inst.id)}
                      className={`flex-none rounded px-2.5 py-1 text-xs font-medium ${
                        inst.id === currentInstance?.id
                          ? 'bg-[#B89254] font-bold text-[#11151C]'
                          : 'bg-white border border-[#DED8CC] text-slate-600'
                      }`}
                    >
                      {inst.caseLabel} ({inst.checkedKeys.length})
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Sections & Checkboxes */}
            <div className="space-y-4">
              {currentTemplate.sections.map((sec, sIdx) => (
                <div key={sec.heading}>
                  <h3 className="font-display text-sm font-bold text-[#0E223D] border-b border-[#EFECE5] pb-1.5 mb-2">
                    {sec.heading}
                  </h3>
                  <div className="space-y-2">
                    {sec.items.map((itemText, iIdx) => {
                      const key = `${sIdx}-${iIdx}`;
                      const checked = Boolean(currentInstance?.checkedKeys.includes(key));
                      return (
                        <label
                          key={key}
                          className={`flex items-start gap-2.5 rounded-md border p-2.5 cursor-pointer transition-colors ${
                            checked
                              ? 'border-emerald-200 bg-emerald-50/50 text-slate-500 line-through'
                              : 'border-[#EAE5DA] bg-[#FAF9F6] text-[#11151C] hover:border-[#B89254]'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleChecklistItem(key)}
                            className="mt-1 h-4 w-4 rounded accent-[#0E223D]"
                          />
                          <span className="text-xs sm:text-[13px] leading-5">{itemText}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>

            {/* Actions */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#EFECE5] pt-4">
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={copyMissingChecklistItems}
                  className="inline-flex items-center gap-1.5 rounded bg-[#B89254] px-3.5 py-2 text-xs font-bold text-[#11151C]"
                >
                  <Copy className="h-3.5 w-3.5" /> 一键复制「未齐材料催收清单」发微信
                </button>
                {currentTemplate.csvHref && (
                  <a
                    href={currentTemplate.csvHref}
                    download
                    className="inline-flex items-center gap-1.5 rounded border border-[#D8D1C3] bg-white px-3 py-2 text-xs font-semibold text-[#0E223D]"
                  >
                    <Download className="h-3.5 w-3.5" /> 下载配套授权链 CSV 模板
                  </a>
                )}
              </div>

              {currentInstance && (
                <button
                  type="button"
                  onClick={() => {
                    if (!window.confirm(`确定删除分案卡「${currentInstance.caseLabel || "未命名"}」吗？删除后无法恢复。`)) return;
                    setChecklists(checklists.filter((c) => c.id !== currentInstance.id));
                  }}
                  className="inline-flex items-center gap-1 text-xs text-slate-400 hover:text-red-600"
                >
                  <Trash2 className="h-3.5 w-3.5" /> 删除当前分案卡
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

const STATUS_TONE: Record<string, string> = {
  current: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  pending: 'bg-amber-50 text-amber-800 border-amber-200',
  amended: 'bg-orange-50 text-orange-800 border-orange-200',
  repealed: 'bg-slate-100 text-slate-500 border-slate-200',
};

const CorpusCatalog: React.FC<{ corpus: LawsCorpusPayload }> = ({ corpus }) => {
  const statuses = useMemo(() => resolveDocStatuses(corpus), [corpus]);
  const rows = useMemo(
    () => [
      {
        id: 'civil_code',
        title: '中华人民共和国民法典',
        status: 'current',
        effectiveFrom: '2021-01-01',
        count: corpus.civilArticles.length,
        url: FLK_HOME,
        amendedArticles: 0,
      },
      ...corpus.companionDocs.map((d) => ({
        id: d.id,
        title: d.shortTitle,
        status: statuses.get(d.id) || d.status || 'current',
        effectiveFrom: d.effectiveFrom,
        count: d.items.length,
        url: d.sourceUrl || FLK_HOME,
        amendedArticles: d.items.filter((it) => it.status === 'amended').length,
      })),
    ],
    [corpus, statuses]
  );
  return (
    <div className="mt-2 max-h-80 overflow-y-auto rounded-lg border border-[#EAE5DA] bg-[#FBFAF7]">
      <ul className="divide-y divide-[#EFEAE0] text-[11px]">
        {rows.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 px-3 py-1.5">
            <span className="min-w-0 basis-full text-[#11151C] sm:basis-0 sm:flex-1 sm:truncate" title={r.title}>
              {r.title}
            </span>
            {r.amendedArticles > 0 && (
              <span className="flex-none text-[10px] text-orange-700 sm:ml-0">{r.amendedArticles} 条已被修改</span>
            )}
            <span className={`flex-none rounded border px-1.5 py-px text-[10px] ${STATUS_TONE[r.status] || STATUS_TONE.current}`}>
              {lawStatusLabel(r.status, r.effectiveFrom)}
            </span>
            <span className="w-12 flex-none text-right tabular-nums text-slate-500">{r.count} 条</span>
            <a
              href={r.url}
              target="_blank"
              rel="noreferrer"
              className="flex-none text-[#9A773E] hover:underline"
            >
              {r.url === FLK_HOME ? '查数据库' : '原文'}
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
};

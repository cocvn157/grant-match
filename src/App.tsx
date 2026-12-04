import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Coins,
  FastForward,
  ShieldAlert,
  ShieldCheck,
  Users,
  Wallet,
} from 'lucide-react';
import { AllocationComparisonChart } from './components/AllocationComparisonChart';
import { AuditDrawer } from './components/AuditDrawer';
import {
  formatBpsPercent,
  formatGnot,
  formatUgnot,
  shortAddr,
  shortDigest,
} from './engine/math';
import {
  ACTORS,
  createScenario,
  labelForAddress,
  makeGrassrootsDonor,
  makeSybilWallet,
  SCENARIO_PRESETS,
} from './engine/presets';
import type { LoadedScenario } from './engine/presets';
import type { PendingBalanceRow, ScenarioPresetId } from './engine/types';

interface NoticeState {
  tone: 'emerald' | 'ochre' | 'vermilion';
  title: string;
  detail: string;
}

const PAIRWISE_M_OPTIONS: Array<{ label: string; value: bigint }> = [
  { label: '0.10', value: 100_000n },
  { label: '0.25', value: 250_000n },
  { label: '0.50', value: 500_000n },
  { label: '1.00', value: 1_000_000n },
  { label: '2.50', value: 2_500_000n },
];

export const App: React.FC = () => {
  const [presetId, setPresetId] = useState<ScenarioPresetId>('sybil-split-defeated');
  const [scenario, setScenario] = useState<LoadedScenario>(() =>
    createScenario('sybil-split-defeated'),
  );
  const [version, setVersion] = useState(0);
  const [selectedProjectId, setSelectedProjectId] = useState<number>(1);
  const [previewPairwiseM, setPreviewPairwiseM] = useState<bigint>(250_000n);
  const [renderPath, setRenderPath] = useState<string>('round/1');
  const [notice, setNotice] = useState<NoticeState>({
    tone: 'emerald',
    title: 'Pairwise-Bounded QF active',
    detail:
      '4 colluding whale wallets are clamped below M = 0.25 GNOT per pair, reclaiming matching pool funds for grassroots public goods.',
  });

  const bump = () => setVersion((v) => v + 1);

  const handleLoadPreset = (id: ScenarioPresetId) => {
    const next = createScenario(id);
    setPresetId(id);
    setScenario(next);
    setSelectedProjectId(1);
    setPreviewPairwiseM(next.preset.defaultPairwiseM);
    setRenderPath(`round/${next.roundId}`);
    setNotice({
      tone: 'emerald',
      title: `Loaded scenario: ${next.preset.title}`,
      detail: next.preset.summary,
    });
    bump();
  };

  const { engine, roundId } = scenario;

  // Derived read-only views (version forces recomputation after engine mutations)
  const snapshot = useMemo(() => {
    void version;
    const round = engine.getRound(roundId);
    const phase = engine.getRoundPhase(roundId);
    const stats = engine.getStats();
    const evaluation = engine.computeRoundEvaluation(roundId, previewPairwiseM);
    const audits = engine.getAudits();
    const renderOutput = engine.render(renderPath);
    const sponsors = engine.listRoundSponsors(roundId);

    const addrSet = new Set<string>(engine.listPendingAndWithdrawnAddresses());
    for (const s of sponsors) {
      if (s.contributionUgnot > 0n) addrSet.add(s.sponsor);
    }
    const balances: PendingBalanceRow[] = Array.from(addrSet)
      .sort()
      .map((addr) => ({
        address: addr,
        label: labelForAddress(addr),
        pendingUgnot: engine.getPendingClaim(addr),
        withdrawnUgnot: engine.getWithdrawn(addr),
        sponsorRefundableUgnot:
          round.status === 'FINALIZED_UNMATCHED'
            ? engine.getSponsorContribution(roundId, addr)
            : 0n,
      }));

    return { round, phase, stats, evaluation, audits, renderOutput, balances, sponsors };
  }, [engine, roundId, previewPairwiseM, renderPath, version]);

  const { round, phase, stats, evaluation, audits, renderOutput, balances } = snapshot;
  const activeProjects = evaluation.projects;
  const safeSelectedProjectId =
    activeProjects.some((p) => p.project.id === selectedProjectId)
      ? selectedProjectId
      : (activeProjects[0]?.project.id ?? 1);
  const selectedProject = activeProjects.find((p) => p.project.id === safeSelectedProjectId);

  const isPreviewCounterfactual = previewPairwiseM !== round.pairwiseM;

  const handleApplyPairwiseM = () => {
    const next = createScenario(presetId, previewPairwiseM);
    setScenario(next);
    setRenderPath(`round/${next.roundId}`);
    setNotice({
      tone: 'emerald',
      title: `Round re-initialized with Pairwise M = ${formatGnot(previewPairwiseM)}`,
      detail:
        'On-chain pairwiseM is fixed at CreateRound. Scenario replayed deterministically with fresh SHA-256 receipts and Delta = 0 ugnot.',
    });
    bump();
  };

  const handleGrassrootsDonate = () => {
    try {
      const donor = makeGrassrootsDonor(scenario.nextGrassrootsIndex);
      engine.contribute({
        caller: donor,
        roundId,
        projectId: safeSelectedProjectId,
        amountUgnot: 250_000n,
      });
      scenario.nextGrassrootsIndex += 1;
      setNotice({
        tone: 'emerald',
        title: `Grassroots contribution recorded on ${selectedProject?.project.name ?? 'project'}`,
        detail: `${labelForAddress(donor)} contributed 0.25 GNOT (ISqrt = 500). Pairwise matching weights updated deterministically.`,
      });
      bump();
    } catch (err) {
      setNotice({
        tone: 'vermilion',
        title: 'Contribution rejected by realm guard',
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleSimulateCollusion = () => {
    try {
      const targetId =
        activeProjects.find((p) => p.project.recipient === ACTORS.projSybil)?.project.id ??
        safeSelectedProjectId;
      const startIdx = scenario.nextSybilIndex;
      for (let k = 0; k < 4; k++) {
        const wallet = makeSybilWallet(startIdx + k);
        engine.contribute({
          caller: wallet,
          roundId,
          projectId: targetId,
          amountUgnot: 25_000_000n,
        });
      }
      scenario.nextSybilIndex += 4;
      setSelectedProjectId(targetId);
      setNotice({
        tone: 'ochre',
        title: '4-wallet collusion cluster injected (+100.00 GNOT direct)',
        detail:
          'Each colluding pair generated C_ij = 25,000,000 ugnot and was damped by M / (M + C_ij) < 1% of unbounded weight.',
      });
      bump();
    } catch (err) {
      setNotice({
        tone: 'vermilion',
        title: 'Collusion simulation rejected by realm guard',
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleSelfFundingAttack = () => {
    if (!selectedProject) return;
    try {
      engine.contribute({
        caller: selectedProject.project.recipient,
        roundId,
        projectId: selectedProject.project.id,
        amountUgnot: 5_000_000n,
      });
      bump();
    } catch (err) {
      setNotice({
        tone: 'vermilion',
        title: 'Self-funding wash attack blocked on-chain',
        detail: `Realm panic: "${err instanceof Error ? err.message : String(err)}" (${selectedProject.project.name} recipient ${shortAddr(selectedProject.project.recipient)}).`,
      });
    }
  };

  const handleFundMatchingPool = () => {
    try {
      const newPool = engine.fundMatchingPool({
        caller: ACTORS.sponsorSecondary,
        roundId,
        amountUgnot: 10_000_000n,
      });
      setNotice({
        tone: 'emerald',
        title: 'Matching pool topped up (+10.00 GNOT)',
        detail: `Gno Foundation Co-Sponsor added 10.00 GNOT. Total matching pool is now ${formatGnot(newPool)}.`,
      });
      bump();
    } catch (err) {
      setNotice({
        tone: 'vermilion',
        title: 'FundMatchingPool rejected',
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleAdvanceAndFinalize = () => {
    try {
      const curH = engine.getBlockHeight();
      if (curH <= round.endHeight) {
        engine.advanceBlocks(round.endHeight - curH + 1n);
      }
      const nextStatus = engine.finalizeRound({
        caller: ACTORS.sponsorPrimary,
        roundId,
      });
      setPreviewPairwiseM(round.pairwiseM);
      setNotice({
        tone: nextStatus === 'FINALIZED' ? 'emerald' : 'ochre',
        title: `Round #${roundId} finalized as ${nextStatus}`,
        detail:
          nextStatus === 'FINALIZED'
            ? `Block #${engine.getBlockHeight().toString()}: authoritative Pairwise-Bounded weights locked. Recipients may now claim grants with exact 0 ugnot dust.`
            : `Block #${engine.getBlockHeight().toString()}: zero pairwise quorum reached. 100% of the matching pool (${formatGnot(round.matchingPoolUgnot)}) unlocked for sponsor refunds.`,
      });
      bump();
    } catch (err) {
      setNotice({
        tone: 'vermilion',
        title: 'FinalizeRound rejected',
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleClaimSingleProject = (projectId: number) => {
    const target = activeProjects.find((p) => p.project.id === projectId);
    if (!target) return;
    try {
      const payout = engine.claimProjectGrant({
        caller: target.project.recipient,
        roundId,
        projectId,
      });
      setNotice({
        tone: 'emerald',
        title: `Grant claimed by ${target.project.name}`,
        detail: `Credited ${formatGnot(payout)} (${formatUgnot(payout)}) to pull-claim balance. Remaining matching dust invariant holds.`,
      });
      bump();
    } catch (err) {
      setNotice({
        tone: 'vermilion',
        title: 'ClaimProjectGrant rejected',
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleClaimAllGrants = () => {
    let claimedCount = 0;
    let totalCredited = 0n;
    for (const item of activeProjects) {
      if (item.project.claimed) continue;
      if (item.project.remainingDirectUgnot === 0n && item.project.remainingMatchWeight === 0n) {
        continue;
      }
      totalCredited += engine.claimProjectGrant({
        caller: item.project.recipient,
        roundId,
        projectId: item.project.id,
      });
      claimedCount += 1;
    }

    if (round.status === 'FINALIZED_UNMATCHED') {
      for (const s of snapshot.sponsors) {
        if (s.contributionUgnot > 0n) {
          totalCredited += engine.claimSponsorRefund({
            caller: s.sponsor,
            roundId,
          });
          claimedCount += 1;
        }
      }
    }

    if (claimedCount > 0) {
      engine.verifySolvency();
      setNotice({
        tone: 'emerald',
        title: `Zero-dust settlement complete (${claimedCount} claims credited)`,
        detail: `Credited ${formatGnot(totalCredited)} (${formatUgnot(totalCredited)}) to pending pull-claims. Residual round dust: 0 ugnot.`,
      });
      bump();
    }
  };

  const handleClaimSponsorRefund = (sponsorAddr: string) => {
    try {
      const ref = engine.claimSponsorRefund({ caller: sponsorAddr, roundId });
      setNotice({
        tone: 'emerald',
        title: `Sponsor refund credited to ${labelForAddress(sponsorAddr)}`,
        detail: `Returned ${formatGnot(ref)} (${formatUgnot(ref)}) to CEI pending claims.`,
      });
      bump();
    } catch (err) {
      setNotice({
        tone: 'vermilion',
        title: 'ClaimSponsorRefund rejected',
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleWithdrawAddress = (addr: string) => {
    try {
      const amount = engine.withdraw(addr);
      engine.verifySolvency();
      setNotice({
        tone: 'emerald',
        title: `CEI withdrawal executed for ${labelForAddress(addr)}`,
        detail: `Transferred ${formatGnot(amount)} (${formatUgnot(amount)}). VerifySolvency() confirmed Delta = 0 ugnot.`,
      });
      bump();
    } catch (err) {
      setNotice({
        tone: 'vermilion',
        title: 'Withdraw rejected',
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleWithdrawAll = () => {
    let count = 0;
    let total = 0n;
    for (const row of balances) {
      if (row.pendingUgnot > 0n) {
        total += engine.withdraw(row.address);
        count += 1;
      }
    }
    if (count > 0) {
      engine.verifySolvency();
      setNotice({
        tone: 'emerald',
        title: `CEI withdrawals settled (${count} accounts)`,
        detail: `Disbursed ${formatGnot(total)} (${formatUgnot(total)}). Remaining realm balance: ${formatUgnot(engine.getStats().expectedRealmBalanceUgnot)} (Delta = 0 ugnot).`,
      });
      bump();
    }
  };

  const hasClaimableItems =
    round.status !== 'ACTIVE' &&
    (activeProjects.some(
      (p) =>
        !p.project.claimed &&
        (p.project.remainingDirectUgnot > 0n || p.project.remainingMatchWeight > 0n),
    ) ||
      (round.status === 'FINALIZED_UNMATCHED' && round.remainingSponsorRefundUgnot > 0n));

  const hasPendingWithdrawals = stats.totalPendingClaimsUgnot > 0n;

  return (
    <div className="gm-shell">
      {/* Masthead */}
      <header className="gm-header">
        <div className="gm-brand">
          <div className="gm-brand-mark" aria-hidden="true">
            <svg width="18" height="18" viewBox="0 0 18 18" fill="none">
              <rect x="2" y="9" width="6" height="7" rx="1.5" fill="#FFFFFF" opacity="0.55" />
              <rect x="10" y="2" width="6" height="14" rx="1.5" fill="#FFFFFF" />
            </svg>
          </div>
          <div className="gm-brand-text">
            <h1 className="gm-title">GrantMatch</h1>
            <p className="gm-subtitle">
              Pairwise-Bounded Quadratic Funding & Anti-Collusion Public Goods Realm on Gno.land
            </p>
          </div>
        </div>

        <div className="gm-header-meta">
          <span className="gm-meta-chip">
            <span
              className={`gm-dot ${
                phase === 'CONTRIBUTING'
                  ? 'emerald'
                  : phase === 'FINALIZED_UNMATCHED'
                    ? 'ochre'
                    : 'muted'
              }`}
            />
            {phase}
          </span>
          <span className="gm-meta-chip">
            {stats.chainId} · Block #{stats.blockHeight.toString()}
          </span>
          <span className="gm-meta-chip solvency-ok" data-testid="solvency-badge">
            <ShieldCheck size={14} strokeWidth={1.5} />
            Delta = {stats.conservationDiscrepancy.toString()} ugnot
          </span>
        </div>
      </header>

      {/* Preset Scenario Selector */}
      <nav className="gm-presets" aria-label="Round scenarios">
        {SCENARIO_PRESETS.map((p) => (
          <button
            key={p.id}
            type="button"
            className={`gm-preset-btn ${presetId === p.id ? 'active' : ''}`}
            onClick={() => handleLoadPreset(p.id)}
          >
            <span className="gm-preset-title">{p.title}</span>
            <span className="gm-preset-sub">{p.subtitle}</span>
          </button>
        ))}
      </nav>

      {/* 4 Compact Stat Cards */}
      <section className="gm-kpis" aria-label="Round accounting summary">
        <div className="gm-kpi-card">
          <span className="gm-kpi-label">Matching pool</span>
          <span className="gm-kpi-value" data-testid="kpi-matching-pool">
            {formatGnot(round.matchingPoolUgnot)}
          </span>
          <span className="gm-kpi-note">
            Pairwise ceiling M = {formatGnot(evaluation.pairwiseM)}
            {isPreviewCounterfactual ? ' (preview)' : ''}
          </span>
        </div>

        <div className="gm-kpi-card">
          <span className="gm-kpi-label">Direct contributions</span>
          <span className="gm-kpi-value" data-testid="kpi-direct">
            {formatGnot(round.totalDirectUgnot)}
          </span>
          <span className="gm-kpi-note">
            {round.contributorCount} distinct donors across {round.projectCount} projects
          </span>
        </div>

        <div className="gm-kpi-card">
          <span className="gm-kpi-label">Collusion savings reclaimed</span>
          <span
            className={`gm-kpi-value ${
              evaluation.collusionSavingsReclaimedUgnot > 0n ? 'emerald' : ''
            }`}
            data-testid="kpi-reclaimed"
          >
            {formatGnot(evaluation.collusionSavingsReclaimedUgnot, true)}
          </span>
          <span className="gm-kpi-note">
            {formatBpsPercent(evaluation.reclaimedShareBps)} of pool shifted vs Standard QF
          </span>
        </div>

        <div className="gm-kpi-card">
          <span className="gm-kpi-label">Conservation discrepancy</span>
          <span className="gm-kpi-value emerald" data-testid="kpi-conservation">
            {formatUgnot(stats.conservationDiscrepancy)}
          </span>
          <span className="gm-kpi-note">
            Vault {formatGnot(stats.expectedRealmBalanceUgnot)} · Withdrawn{' '}
            {formatGnot(stats.totalWithdrawnUgnot)}
          </span>
        </div>
      </section>

      {/* Asymmetric Primary Split: Left Wide Allocation Sheet + Right Attack Lab */}
      <main className="gm-main-grid">
        <div className="gm-col-stack">
          {/* Hero Visual Moment: Standard QF vs Pairwise-Bounded QF SVG Comparison */}
          <section className="gm-panel" aria-label="Matching allocation comparison chart">
            <div className="gm-panel-head">
              <div>
                <h2 className="gm-panel-title">
                  Standard QF vs Pairwise-Bounded QF allocation
                </h2>
                <p className="gm-panel-caption">
                  {round.title} · Window #{round.startHeight.toString()}–#{round.endHeight.toString()} ·
                  Receipt {shortDigest(round.latestReceiptDigest)}
                </p>
              </div>
              <div className="gm-legend">
                <span className="gm-legend-item">
                  <span className="gm-swatch standard" />
                  Standard QF
                </span>
                <span className="gm-legend-item">
                  <span className="gm-swatch pairwise" />
                  Pairwise lift
                </span>
                <span className="gm-legend-item">
                  <span className="gm-swatch damped" />
                  Collusion damped
                </span>
              </div>
            </div>

            <AllocationComparisonChart
              evaluation={evaluation}
              selectedProjectId={safeSelectedProjectId}
              onSelectProject={setSelectedProjectId}
            />
          </section>

          {/* Project Allocation & Claim Ledger Table */}
          <section className="gm-panel" aria-label="Project allocation ledger">
            <div className="gm-panel-head" style={{ marginBottom: 12 }}>
              <div>
                <h2 className="gm-panel-title">Project grant ledger</h2>
                <p className="gm-panel-caption">
                  Click a row to target donations or wash-funding tests; claim zero-dust payouts
                  once finalized
                </p>
              </div>
            </div>

            <div className="gm-table-wrap">
              <table className="gm-table">
                <thead>
                  <tr>
                    <th>Project</th>
                    <th className="num">Donors</th>
                    <th className="num">Direct (GNOT)</th>
                    <th className="num">Std QF</th>
                    <th className="num">Pairwise</th>
                    <th className="num">Shift</th>
                    <th className="num">State</th>
                  </tr>
                </thead>
                <tbody>
                  {activeProjects.map((item) => {
                    const isSelected = item.project.id === safeSelectedProjectId;
                    const deltaClass =
                      item.collusionDeltaUgnot > 0n
                        ? 'gm-delta-pos'
                        : item.collusionDeltaUgnot < 0n
                          ? 'gm-delta-neg'
                          : 'gm-delta-zero';
                    const canClaim =
                      round.status !== 'ACTIVE' &&
                      !item.project.claimed &&
                      (item.project.remainingDirectUgnot > 0n ||
                        item.project.remainingMatchWeight > 0n);

                    return (
                      <tr
                        key={item.project.id}
                        className={isSelected ? 'selected' : ''}
                        onClick={() => setSelectedProjectId(item.project.id)}
                        style={{ cursor: 'pointer' }}
                      >
                        <td>
                          <div className="gm-proj-name">{item.project.name}</div>
                          <div className="gm-proj-addr">
                            #{item.project.id} · {shortAddr(item.project.recipient)}
                          </div>
                        </td>
                        <td className="num">{item.project.contributorCount}</td>
                        <td className="num">
                          {formatGnot(item.project.directUgnot).replace(' GNOT', '')}
                        </td>
                        <td className="num">
                          {formatGnot(item.standardMatchUgnot).replace(' GNOT', '')}
                        </td>
                        <td className="num" style={{ fontWeight: 500 }}>
                          {formatGnot(item.pairwiseMatchUgnot).replace(' GNOT', '')}
                        </td>
                        <td className={`num ${deltaClass}`}>
                          {formatGnot(item.collusionDeltaUgnot, true).replace(' GNOT', '')}
                        </td>
                        <td className="num">
                          {item.project.claimed ? (
                            <span className="gm-status-tag">
                              <span className="gm-dot emerald" />
                              Claimed
                            </span>
                          ) : canClaim ? (
                            <button
                              type="button"
                              className="gm-btn compact primary"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleClaimSingleProject(item.project.id);
                              }}
                            >
                              Claim grant
                            </button>
                          ) : (
                            <span className="gm-delta-zero">
                              {round.status === 'ACTIVE' ? 'Escrowed' : 'Zero balance'}
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        </div>

        {/* Right Column: Attack Lab & Round Controls */}
        <aside className="gm-panel" aria-label="Attack lab and round controls">
          <div className="gm-panel-head" style={{ marginBottom: 14 }}>
            <div>
              <h2 className="gm-panel-title">Attack lab & round controls</h2>
              <p className="gm-panel-caption">
                Deterministic Gno v0.9 realm execution with 128-bit integer parity
              </p>
            </div>
          </div>

          {/* Live Action Notice */}
          <div
            className={`gm-notice ${notice.tone}`}
            style={{ marginBottom: 16 }}
            role="status"
            data-testid="action-notice"
          >
            <span className="gm-notice-icon">
              {notice.tone === 'vermilion' ? (
                <ShieldAlert size={16} strokeWidth={1.5} />
              ) : notice.tone === 'ochre' ? (
                <AlertTriangle size={16} strokeWidth={1.5} />
              ) : (
                <CheckCircle2 size={16} strokeWidth={1.5} />
              )}
            </span>
            <div>
              <div style={{ fontWeight: 600 }}>{notice.title}</div>
              <div>{notice.detail}</div>
            </div>
          </div>

          {/* Target Project */}
          <div className="gm-control-group">
            <label className="gm-group-label" htmlFor="target-project-select">
              <span>Target project</span>
              <span className="mono">#{safeSelectedProjectId}</span>
            </label>
            <select
              id="target-project-select"
              className="gm-select"
              value={safeSelectedProjectId}
              onChange={(e) => setSelectedProjectId(Number(e.target.value))}
            >
              {activeProjects.map((item) => (
                <option key={item.project.id} value={item.project.id}>
                  #{item.project.id} {item.project.name} ({item.project.contributorCount} donors)
                </option>
              ))}
            </select>
          </div>

          {/* Tune Pairwise M */}
          <div className="gm-control-group">
            <div className="gm-group-label">
              <span>Tune Pairwise ceiling M (GNOT)</span>
              <span className="mono">{formatUgnot(previewPairwiseM)}</span>
            </div>
            <div className="gm-m-pills">
              {PAIRWISE_M_OPTIONS.map((opt) => (
                <button
                  key={opt.label}
                  type="button"
                  className={`gm-m-pill ${previewPairwiseM === opt.value ? 'active' : ''}`}
                  onClick={() => setPreviewPairwiseM(opt.value)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            {isPreviewCounterfactual && round.status === 'ACTIVE' && (
              <button
                type="button"
                className="gm-btn compact"
                onClick={handleApplyPairwiseM}
                style={{ marginTop: 4 }}
              >
                <ArrowUpRight size={14} strokeWidth={1.5} />
                Apply M = {formatGnot(previewPairwiseM)} to active round
              </button>
            )}
          </div>

          {/* Donation & Attack Simulation */}
          <div className="gm-control-group">
            <div className="gm-group-label">
              <span>Contributions & adversarial tests</span>
              <span className="mono">{round.status === 'ACTIVE' ? 'Open' : 'Locked'}</span>
            </div>
            <div className="gm-btn-stack">
              <button
                type="button"
                className="gm-btn primary"
                disabled={round.status !== 'ACTIVE'}
                onClick={handleGrassrootsDonate}
              >
                <Users size={16} strokeWidth={1.5} />
                Contribute as grassroots donor
                <span className="gm-btn-meta">+0.25 GNOT</span>
              </button>

              <button
                type="button"
                className="gm-btn ochre"
                disabled={round.status !== 'ACTIVE'}
                onClick={handleSimulateCollusion}
              >
                <AlertTriangle size={16} strokeWidth={1.5} />
                Simulate 4-wallet collusion cluster
                <span className="gm-btn-meta">+100 GNOT</span>
              </button>

              <button
                type="button"
                className="gm-btn vermilion"
                disabled={round.status !== 'ACTIVE'}
                onClick={handleSelfFundingAttack}
              >
                <ShieldAlert size={16} strokeWidth={1.5} />
                Attempt self-funding wash attack
                <span className="gm-btn-meta">Blocked</span>
              </button>

              <button
                type="button"
                className="gm-btn"
                disabled={round.status !== 'ACTIVE'}
                onClick={handleFundMatchingPool}
              >
                <Coins size={16} strokeWidth={1.5} />
                Fund matching pool
                <span className="gm-btn-meta">+10.00 GNOT</span>
              </button>
            </div>
          </div>

          {/* Settlement & CEI Withdraw */}
          <div className="gm-control-group">
            <div className="gm-group-label">
              <span>Finalize & zero-dust CEI settlement</span>
              <span className="mono">End #{round.endHeight.toString()}</span>
            </div>
            <div className="gm-btn-stack">
              <button
                type="button"
                className="gm-btn"
                disabled={round.status !== 'ACTIVE'}
                onClick={handleAdvanceAndFinalize}
              >
                <FastForward size={16} strokeWidth={1.5} />
                Advance block & finalize round
                <span className="gm-btn-meta">#{ (round.endHeight + 1n).toString() }</span>
              </button>

              <button
                type="button"
                className="gm-btn primary"
                disabled={!hasClaimableItems}
                onClick={handleClaimAllGrants}
              >
                <CheckCircle2 size={16} strokeWidth={1.5} />
                {round.status === 'FINALIZED_UNMATCHED'
                  ? 'Claim direct & sponsor refunds'
                  : 'Claim project grants (zero-dust)'}
                <span className="gm-btn-meta">0 dust</span>
              </button>

              <button
                type="button"
                className="gm-btn"
                disabled={!hasPendingWithdrawals}
                onClick={handleWithdrawAll}
              >
                <Wallet size={16} strokeWidth={1.5} />
                Withdraw pending claims (CEI)
                <span className="gm-btn-meta">{formatGnot(stats.totalPendingClaimsUgnot)}</span>
              </button>
            </div>
          </div>
        </aside>
      </main>

      {/* Lower Verification Tabs */}
      <AuditDrawer
        round={round}
        evaluation={evaluation}
        stats={stats}
        audits={audits}
        balances={balances}
        renderOutput={renderOutput}
        renderPath={renderPath}
        onChangeRenderPath={setRenderPath}
        onWithdrawAddress={handleWithdrawAddress}
        onClaimSponsorRefund={handleClaimSponsorRefund}
      />
    </div>
  );
};

export default App;

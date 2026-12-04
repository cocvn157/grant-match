import React, { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import {
  formatBpsPercent,
  formatGnot,
  formatUgnot,
  shortAddr,
  shortDigest,
} from '../engine/math';
import { labelForAddress } from '../engine/presets';
import { REALM_PKG_PATH } from '../engine/grantMatchEngine';
import type {
  AuditEntry,
  FundingRound,
  PendingBalanceRow,
  ProtocolStats,
  RoundEvaluation,
} from '../engine/types';

type DrawerTab = 'pairwise' | 'claims' | 'audit' | 'gnoweb';

interface Props {
  round: FundingRound;
  evaluation: RoundEvaluation;
  stats: ProtocolStats;
  audits: AuditEntry[];
  balances: PendingBalanceRow[];
  renderOutput: string;
  renderPath: string;
  onChangeRenderPath: (path: string) => void;
  onWithdrawAddress: (addr: string) => void;
  onClaimSponsorRefund: (addr: string) => void;
}

const GNOKEY_COMMANDS = `# 1) Publish GrantMatch realm to Gno.land onyx-1 (tavern-builder)
gnokey maketx addpkg \\
  -pkgpath "${REALM_PKG_PATH}" \\
  -pkgdir "./realm" \\
  -gas-fee 1000000ugnot -gas-wanted 12000000 \\
  -broadcast -chainid onyx-1 -remote https://rpc.onyx.gno.land:443 \\
  tavern-builder

# 2) Open a Pairwise-Bounded QF Round with 10 GNOT matching pool (M = 0.25 GNOT)
gnokey maketx call \\
  -pkgpath "${REALM_PKG_PATH}" \\
  -func "CreateRound" \\
  -args "Gno Public Goods Round #15" -args "250000" -args "10000" -args "50000000" -args "100" -args "5000" \\
  -send "10000000ugnot" \\
  -gas-fee 1000000ugnot -gas-wanted 5000000 \\
  -broadcast -chainid onyx-1 -remote https://rpc.onyx.gno.land:443 \\
  tavern-builder`;

export const AuditDrawer: React.FC<Props> = ({
  round,
  evaluation,
  stats,
  audits,
  balances,
  renderOutput,
  renderPath,
  onChangeRenderPath,
  onWithdrawAddress,
  onClaimSponsorRefund,
}) => {
  const [activeTab, setActiveTab] = useState<DrawerTab>('pairwise');
  const [copied, setCopied] = useState(false);

  const handleCopyCli = () => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      navigator.clipboard.writeText(GNOKEY_COMMANDS).catch(() => undefined);
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  return (
    <section className="gm-panel gm-lower-section" aria-label="Protocol audit and verification">
      <div className="gm-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'pairwise'}
          className={`gm-tab ${activeTab === 'pairwise' ? 'active' : ''}`}
          onClick={() => setActiveTab('pairwise')}
        >
          Pairwise coordination ({evaluation.topCoordinatedPairs.length})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'claims'}
          className={`gm-tab ${activeTab === 'claims' ? 'active' : ''}`}
          onClick={() => setActiveTab('claims')}
        >
          CEI pull-claims & solvency
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'audit'}
          className={`gm-tab ${activeTab === 'audit' ? 'active' : ''}`}
          onClick={() => setActiveTab('audit')}
        >
          SHA-256 audit chain ({audits.length})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'gnoweb'}
          className={`gm-tab ${activeTab === 'gnoweb' ? 'active' : ''}`}
          onClick={() => setActiveTab('gnoweb')}
        >
          gnoweb Render & gnokey CLI
        </button>
      </div>

      {activeTab === 'pairwise' && (
        <div>
          <div className="gm-formula-box" style={{ marginBottom: 14 }}>
            Pairwise damping rule: C_ij = Sum_q (ISqrt(c_qi) * ISqrt(c_qj)) | W_pairwise(p) =
            Sum_(i&lt;j) floor((k_pij * M) / (M + C_ij)) | Ceiling theorem: Sum_p damped(i,j) &lt; M
            ({formatUgnot(evaluation.pairwiseM)})
          </div>
          {evaluation.topCoordinatedPairs.length === 0 ? (
            <p className="gm-panel-caption">
              No donor pairs detected yet. At least two distinct contributors must back the same
              project to generate quadratic matching weight.
            </p>
          ) : (
            <div className="gm-table-wrap">
              <table className="gm-table">
                <thead>
                  <tr>
                    <th>Donor pair (i, j)</th>
                    <th className="num">Shared grants</th>
                    <th className="num">Coordination C_ij</th>
                    <th className="num">Damping M / (M + C_ij)</th>
                    <th className="num">Total damped weight</th>
                    <th>Ceiling check</th>
                  </tr>
                </thead>
                <tbody>
                  {evaluation.topCoordinatedPairs.map((pair) => {
                    const heavilyDamped = pair.dampingFactorBps < 2000n;
                    return (
                      <tr key={`${pair.donorA}:${pair.donorB}`}>
                        <td>
                          <span className="gm-proj-name">{labelForAddress(pair.donorA)}</span>
                          <span style={{ color: '#66786d', margin: '0 6px' }}>×</span>
                          <span className="gm-proj-name">{labelForAddress(pair.donorB)}</span>
                        </td>
                        <td className="num">{pair.sharedProjects}</td>
                        <td className="num">{formatUgnot(pair.coordinationScore)}</td>
                        <td className={`num ${heavilyDamped ? 'gm-delta-neg' : 'gm-delta-pos'}`}>
                          {formatBpsPercent(pair.dampingFactorBps)}
                        </td>
                        <td className="num">{formatUgnot(pair.totalDampedWeight)}</td>
                        <td>
                          <span className="gm-status-tag">
                            <span
                              className={`gm-dot ${heavilyDamped ? 'ochre' : 'emerald'}`}
                            />
                            {heavilyDamped
                              ? 'Collusion clamped < M'
                              : 'Grassroots verified < M'}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {activeTab === 'claims' && (
        <div>
          <div className="gm-formula-box" style={{ marginBottom: 14 }}>
            VerifySolvency() equation: Deposited ({formatUgnot(stats.totalDepositedUgnot)}) = Round
            reserves ({formatUgnot(stats.totalRoundReservesUgnot)}) + Pending claims (
            {formatUgnot(stats.totalPendingClaimsUgnot)}) + Withdrawn (
            {formatUgnot(stats.totalWithdrawnUgnot)}) → Discrepancy Delta ={' '}
            {formatUgnot(stats.conservationDiscrepancy)}
          </div>
          <div className="gm-table-wrap">
            <table className="gm-table">
              <thead>
                <tr>
                  <th>Account</th>
                  <th>Address</th>
                  <th className="num">Sponsor refundable</th>
                  <th className="num">Pending pull-claim</th>
                  <th className="num">Withdrawn (CEI)</th>
                  <th className="num">Action</th>
                </tr>
              </thead>
              <tbody>
                {balances.length === 0 ? (
                  <tr>
                    <td colSpan={6} style={{ color: '#66786d' }}>
                      Finalize the round and claim grants or sponsor refunds to populate pull-claim
                      balances.
                    </td>
                  </tr>
                ) : (
                  balances.map((row) => (
                    <tr key={row.address}>
                      <td className="gm-proj-name">{row.label}</td>
                      <td className="mono" style={{ fontSize: 12, color: '#66786d' }}>
                        {shortAddr(row.address)}
                      </td>
                      <td className="num">{formatGnot(row.sponsorRefundableUgnot)}</td>
                      <td className="num">{formatGnot(row.pendingUgnot)}</td>
                      <td className="num">{formatGnot(row.withdrawnUgnot)}</td>
                      <td className="num">
                        {round.status === 'FINALIZED_UNMATCHED' &&
                        row.sponsorRefundableUgnot > 0n ? (
                          <button
                            type="button"
                            className="gm-btn compact ochre"
                            onClick={() => onClaimSponsorRefund(row.address)}
                          >
                            Claim refund
                          </button>
                        ) : row.pendingUgnot > 0n ? (
                          <button
                            type="button"
                            className="gm-btn compact primary"
                            onClick={() => onWithdrawAddress(row.address)}
                          >
                            Withdraw CEI
                          </button>
                        ) : (
                          <span className="gm-delta-zero">Settled</span>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {activeTab === 'audit' && (
        <div className="gm-table-wrap">
          <table className="gm-table">
            <thead>
              <tr>
                <th className="num">Seq</th>
                <th className="num">Block</th>
                <th>Action</th>
                <th>Actor</th>
                <th className="num">Amount</th>
                <th>Note</th>
                <th>SHA-256 digest</th>
              </tr>
            </thead>
            <tbody>
              {[...audits].reverse().slice(0, 16).map((entry) => (
                <tr key={entry.seq}>
                  <td className="num">{entry.seq}</td>
                  <td className="num">{entry.height.toString()}</td>
                  <td className="mono" style={{ fontSize: 12 }}>
                    {entry.action}
                  </td>
                  <td>{labelForAddress(entry.actor)}</td>
                  <td className="num">{formatUgnot(entry.amountUgnot)}</td>
                  <td style={{ color: '#425449', fontSize: 12 }}>{entry.note}</td>
                  <td className="mono" style={{ fontSize: 12, color: '#66786d' }}>
                    {shortDigest(entry.digest)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {activeTab === 'gnoweb' && (
        <div className="gm-two-col-meta">
          <div>
            <div className="gm-route-bar">
              {[
                { path: '', label: 'Render("")' },
                { path: `round/${round.id}`, label: `Render("round/${round.id}")` },
                { path: 'audit', label: 'Render("audit")' },
                { path: 'safety', label: 'Render("safety")' },
              ].map((route) => (
                <button
                  key={route.path}
                  type="button"
                  className={`gm-btn compact ${renderPath === route.path ? 'primary' : ''}`}
                  onClick={() => onChangeRenderPath(route.path)}
                >
                  {route.label}
                </button>
              ))}
            </div>
            <pre className="gm-code-block" style={{ maxHeight: 300 }}>
              {renderOutput}
            </pre>
          </div>
          <div>
            <div className="gm-route-bar" style={{ justifyContent: 'space-between' }}>
              <span className="gm-group-label">Gno.land onyx-1 deployment CLI</span>
              <button type="button" className="gm-btn compact" onClick={handleCopyCli}>
                {copied ? <Check size={14} strokeWidth={1.5} /> : <Copy size={14} strokeWidth={1.5} />}
                {copied ? 'Copied' : 'Copy commands'}
              </button>
            </div>
            <pre className="gm-code-block" style={{ maxHeight: 300 }}>
              {GNOKEY_COMMANDS}
            </pre>
          </div>
        </div>
      )}
    </section>
  );
};

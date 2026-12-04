import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import App from './App';

describe('GrantMatch Civic Workbench UI', () => {
  it('renders GrantMatch masthead, solvency badge, and initial Sybil Split scenario', () => {
    render(<App />);
    expect(screen.getByRole('heading', { name: 'GrantMatch' })).toBeInTheDocument();
    expect(screen.getByTestId('solvency-badge')).toHaveTextContent('Delta = 0 ugnot');
    expect(screen.getByTestId('kpi-matching-pool')).toHaveTextContent('100.00 GNOT');
    expect(screen.getByTestId('kpi-conservation')).toHaveTextContent('0 ugnot');
  });

  it('renders SVG Standard QF vs Pairwise-Bounded QF comparison chart with all 4 projects', () => {
    render(<App />);
    const svg = screen.getByRole('img', {
      name: /Standard QF versus Pairwise-Bounded QF/i,
    });
    expect(svg).toBeInTheDocument();
    expect(svg.textContent).toContain('Gno Stdlib Documentation');
    expect(svg.textContent).toContain('Colluding Whale Cluster');
  });

  it('shows >70 GNOT collusion savings reclaimed on initial load', () => {
    render(<App />);
    const reclaimedText = screen.getByTestId('kpi-reclaimed').textContent ?? '';
    expect(reclaimedText.startsWith('+7')).toBe(true);
    expect(reclaimedText).toContain('GNOT');
  });

  it('switches cleanly to Grassroots vs Single Whale preset', () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: /Grassroots vs Single Whale/i }));
    expect(screen.getByTestId('kpi-matching-pool')).toHaveTextContent('50.00 GNOT');
    expect(screen.getAllByText('Solo Whale Vanity Repo').length).toBeGreaterThanOrEqual(2);
  });

  it('switches cleanly to Strict Cross-Project Ceiling preset', () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: /Strict Cross-Project Ceiling/i }));
    expect(screen.getByTestId('kpi-matching-pool')).toHaveTextContent('80.00 GNOT');
    expect(screen.getAllByText('Cross-Funded Decoy Pool').length).toBeGreaterThanOrEqual(2);
  });

  it('tunes Pairwise ceiling M preview and applies it deterministically to the active round', () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: '0.10' }));
    const applyBtn = screen.getByRole('button', { name: /Apply M = 0\.10 GNOT/i });
    expect(applyBtn).toBeInTheDocument();
    fireEvent.click(applyBtn);
    expect(screen.getByTestId('action-notice')).toHaveTextContent('Pairwise M = 0.10 GNOT');
    expect(screen.getByTestId('solvency-badge')).toHaveTextContent('Delta = 0 ugnot');
  });

  it('records a grassroots donor contribution (+0.25 GNOT) and updates direct total', () => {
    render(<App />);
    const before = screen.getByTestId('kpi-direct').textContent;
    fireEvent.click(screen.getByRole('button', { name: /Contribute as grassroots donor/i }));
    const after = screen.getByTestId('kpi-direct').textContent;
    expect(after).not.toBe(before);
    expect(screen.getByTestId('action-notice')).toHaveTextContent(
      'Grassroots contribution recorded',
    );
  });

  it('injects a 4-wallet collusion cluster (+100 GNOT) and reports pairwise damping', () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: /Simulate 4-wallet collusion cluster/i }));
    expect(screen.getByTestId('action-notice')).toHaveTextContent(
      '4-wallet collusion cluster injected',
    );
    expect(screen.getByTestId('kpi-direct')).toHaveTextContent('205.30 GNOT');
  });

  it('blocks self-funding wash attack on-chain and displays vermilion security alert', () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: /Attempt self-funding wash attack/i }));
    const notice = screen.getByTestId('action-notice');
    expect(notice).toHaveTextContent('Self-funding wash attack blocked on-chain');
    expect(notice).toHaveTextContent('self-funding rejected');
  });

  it('tops up the matching pool by +10.00 GNOT', () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: /Fund matching pool/i }));
    expect(screen.getByTestId('kpi-matching-pool')).toHaveTextContent('110.00 GNOT');
  });

  it('executes full finalize -> zero-dust claim -> CEI withdraw lifecycle draining vault to 0.00 GNOT', () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: /Advance block & finalize round/i }));
    expect(screen.getByTestId('action-notice')).toHaveTextContent('finalized as FINALIZED');

    fireEvent.click(screen.getByRole('button', { name: /Claim project grants \(zero-dust\)/i }));
    expect(screen.getByTestId('action-notice')).toHaveTextContent('Zero-dust settlement complete');

    fireEvent.click(screen.getByRole('button', { name: /Withdraw pending claims \(CEI\)/i }));
    expect(screen.getByTestId('action-notice')).toHaveTextContent('Remaining realm balance: 0 ugnot');
    expect(screen.getByTestId('solvency-badge')).toHaveTextContent('Delta = 0 ugnot');
  });

  it('executes Zero-Quorum Sponsor Refund preset end-to-end with zero trapped funds', () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: /Zero-Quorum Sponsor Refund/i }));
    expect(screen.getByTestId('kpi-matching-pool')).toHaveTextContent('25.00 GNOT');

    fireEvent.click(screen.getByRole('button', { name: /Advance block & finalize round/i }));
    expect(screen.getByTestId('action-notice')).toHaveTextContent(
      'finalized as FINALIZED_UNMATCHED',
    );

    fireEvent.click(screen.getByRole('button', { name: /Claim direct & sponsor refunds/i }));
    fireEvent.click(screen.getByRole('button', { name: /Withdraw pending claims \(CEI\)/i }));
    expect(screen.getByTestId('action-notice')).toHaveTextContent('Remaining realm balance: 0 ugnot');
  });

  it('displays Pairwise Coordination Matrix, CEI Claims, SHA-256 Audit Chain, and gnoweb Render tabs', () => {
    render(<App />);
    const tablist = screen.getByRole('tablist');

    fireEvent.click(within(tablist).getByRole('tab', { name: /CEI pull-claims/i }));
    expect(screen.getByText(/VerifySolvency\(\) equation/i)).toBeInTheDocument();

    fireEvent.click(within(tablist).getByRole('tab', { name: /SHA-256 audit chain/i }));
    expect(screen.getAllByText('CONTRIBUTION_RECORDED').length).toBeGreaterThan(0);

    fireEvent.click(within(tablist).getByRole('tab', { name: /gnoweb Render/i }));
    expect(screen.getByText(/gnokey maketx addpkg/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Render("safety")' }));
    expect(screen.getByText(/Anti-Collusion & Solvency Guarantees/i)).toBeInTheDocument();
  });

  it('changes target project via select dropdown', () => {
    render(<App />);
    const select = screen.getByLabelText(/Target project/i) as HTMLSelectElement;
    fireEvent.change(select, { target: { value: '2' } });
    expect(select.value).toBe('2');
  });

  it('allows individual per-project grant claiming from ledger table after finalization', () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: /Advance block & finalize round/i }));
    const claimButtons = screen.getAllByRole('button', { name: 'Claim grant' });
    expect(claimButtons.length).toBe(4);
    fireEvent.click(claimButtons[0]);
    expect(screen.getByTestId('action-notice')).toHaveTextContent(
      'Grant claimed by Gno Stdlib Documentation',
    );
  });
});

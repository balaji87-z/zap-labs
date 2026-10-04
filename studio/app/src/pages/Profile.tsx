// Public profile skeleton (spec §7.8 shape): identity card + empty public grid.
// Real public boards arrive with share/lifecycle (P6); until then this page
// shows whoever signs in — guests after the gate relaxes, owners during P3.
import { useSession } from '../session';
import { navigate } from '../router';

export default function Profile({ handle }: { handle: string }) {
  const { user } = useSession();
  const own = user?.username === handle;

  return (
    <div className="dash profile">
      <header className="dash-head">
        <a className="dash-wordmark" href="/" title="Back to the ZapLabs Studio site">
          <svg width="26" height="26" viewBox="0 0 100 100" aria-hidden="true">
            <rect x="4" y="4" width="92" height="92" rx="22" fill="var(--accent)" />
            <path d="M30 30 h40 l-26 40 h26" fill="none" stroke="var(--inverse-text)" strokeWidth="10" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <span>ZapLabs Studio</span>
        </a>
        <div className="dash-head-actions">
          <button className="btn btn-soft" type="button" onClick={() => navigate('/app')}>My boards</button>
        </div>
      </header>

      <section className="profile-hero">
        <span className="profile-avatar" aria-hidden="true">{handle.slice(0, 2).toUpperCase()}</span>
        <div>
          <h1 className="profile-handle">@{handle}</h1>
          <p className="profile-sub">{own ? 'This is you.' : 'Studio board author'}</p>
        </div>
      </section>

      <section className="profile-boards empty-state">
        <h2>Public boards</h2>
        <p>
          {own
            ? 'Boards you share publicly will appear here — you can fork them straight into the studio. Sharing ships with the lifecycle phase (P6).'
            : 'Nothing public yet — boards shared by this author will show up here.'}
        </p>
        {own && <button className="btn btn-primary" type="button" onClick={() => navigate('/app')}>Go to your boards</button>}
      </section>
    </div>
  );
}

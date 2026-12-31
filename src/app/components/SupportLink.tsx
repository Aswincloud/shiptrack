/** The site is free; this is the one place it asks. Same account as .github/FUNDING.yml. */
export const SPONSOR_URL = "https://github.com/sponsors/Aswincloud";

export function SupportLink({ children = "Support ShipTrack" }: { children?: string }) {
  return (
    <a href={SPONSOR_URL} className="support">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
        <path d="M12 21s-7.5-4.7-10-9.3C.3 8.4 1.9 4.5 5.6 4c2.4-.3 4.5.9 6.4 3.3C13.9 4.9 16 3.7 18.4 4c3.7.5 5.3 4.4 3.6 7.7C19.5 16.3 12 21 12 21z" />
      </svg>
      {children}
    </a>
  );
}

/** The Chrok logo on its own: transparent background, no tile and no wordmark text. */
export function BrandMark({ height = 40 }: { height?: number }) {
  return <img src={`${import.meta.env.BASE_URL}chrok-logo.png`} alt="Chrok" height={height} style={{ display: 'block', height, width: 'auto' }} />;
}

export function Brand({ titleId }: { titleId?: string }) {
  return (
    <a className="brand" href="#login" aria-label="Chrok sign in" id={titleId}>
      <BrandMark height={56} />
    </a>
  );
}

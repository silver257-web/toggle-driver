interface PlaceholderPageProps {
  title: string
  description: string
  /** The stage that will build this page, e.g. "Stage 6". When given,
   *  the note names the stage instead of the generic "later stage" line. */
  stage?: string
}

export default function PlaceholderPage({
  title,
  description,
  stage,
}: PlaceholderPageProps) {
  return (
    <div className="placeholder-page">
      <h1>{title}</h1>
      <p>{description}</p>
      <p className="placeholder-note">
        {stage
          ? `Coming in ${stage} — not built yet.`
          : 'Available in a later stage — no data connected yet.'}
      </p>
    </div>
  )
}

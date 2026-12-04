/** A settings row: title and description on the left, controls on the right. */
export function Section({ title, description, children, aside }: { title: string; description: React.ReactNode; children: React.ReactNode; aside?: React.ReactNode }) {
  return (
    <section className="grid gap-x-10 gap-y-4 px-6 py-6 md:grid-cols-[15rem_minmax(0,1fr)]">
      <div>
        <h2 className="font-bold text-ink">{title}</h2>
        <p className="mt-1 text-sm text-ink-2">{description}</p>
        {aside}
      </div>
      <div className="flex min-w-0 flex-col gap-5">{children}</div>
    </section>
  );
}

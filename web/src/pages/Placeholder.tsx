export function Placeholder({ title }: { title: string }) {
  return (
    <>
      <h1>{title}</h1>
      <div className="card empty">Nothing here yet.</div>
    </>
  );
}

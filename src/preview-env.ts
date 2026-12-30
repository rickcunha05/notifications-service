// Executar antes de carregar o Nest e o Prisma. O provedor pode injetar uma
// DATABASE_URL comum a Preview e Production. Nunca usá-la como fallback.
export function isolatePreview(env: NodeJS.ProcessEnv) {
  if (env.VERCEL_ENV !== "preview") return;
  const preview = env.PREVIEW_DATABASE_URL?.trim();
  if (!preview || preview === env.DATABASE_URL) {
    throw new Error("Preview exige PREVIEW_DATABASE_URL de um banco isolado.");
  }
  let db: URL;
  try {
    db = new URL(preview);
  } catch {
    throw new Error("PREVIEW_DATABASE_URL inválida.");
  }
  if (
    !["postgres:", "postgresql:"].includes(db.protocol) ||
    !db.hostname ||
    db.pathname.length < 2
  ) {
    throw new Error("PREVIEW_DATABASE_URL inválida.");
  }
  env.DATABASE_URL = preview;
}

isolatePreview(process.env);

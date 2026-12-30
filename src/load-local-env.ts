import { existsSync } from "node:fs";
import { join } from "node:path";

// Carrega a configuração local antes de importar o Prisma, sem substituir
// variáveis já fornecidas pelo processo ou pelo ambiente de hospedagem.
const local = join(process.cwd(), ".env.local");
if (process.env.NODE_ENV !== "production" && existsSync(local))
  process.loadEnvFile(local);

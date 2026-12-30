import { isolatePreview } from "./preview-env";

it("exige banco separado em Preview e preserva Production", () => {
  const DATABASE_URL = "postgresql://localhost/original";
  const preview = { VERCEL_ENV: "preview", DATABASE_URL };
  expect(() => isolatePreview(preview)).toThrow("PREVIEW_DATABASE_URL");
  expect(() =>
    isolatePreview({ ...preview, PREVIEW_DATABASE_URL: DATABASE_URL }),
  ).toThrow("PREVIEW_DATABASE_URL");
  const custom = {
    ...preview,
    PREVIEW_DATABASE_URL: "postgresql://localhost/teste",
  };
  isolatePreview(custom);
  expect(custom.DATABASE_URL).toBe(custom.PREVIEW_DATABASE_URL);
  const production = { ...preview, VERCEL_ENV: "production" };
  isolatePreview(production);
  expect(production.DATABASE_URL).toBe(DATABASE_URL);
});

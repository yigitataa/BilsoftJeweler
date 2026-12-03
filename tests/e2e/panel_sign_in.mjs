export async function signIn(page, base, label = "A · Makas yöneticisi", path = "/panel/fiyatlar") {
  await page.goto(base + path);
  await page.getByRole("link", { name: "Giriş yap", exact: true }).click();
  await page.getByRole("heading", { name: "Sentetik kimlik sağlayıcısı" }).waitFor();
  await page.getByRole("button", { name: label, exact: true }).click();
}

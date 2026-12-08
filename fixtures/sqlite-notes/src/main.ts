const status = document.querySelector<HTMLParagraphElement>("#status")!;
const error = document.querySelector<HTMLParagraphElement>("#error")!;
const input = document.querySelector<HTMLInputElement>("#note")!;
const button = document.querySelector<HTMLButtonElement>("button")!;
async function api(path: string, body?: unknown) {
  const response = await fetch(
    `/api/${path}`,
    body
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : undefined,
  );
  if (!response.ok)
    throw new Error(
      "Database unavailable. Your note has not been cleared; try again.",
    );
  return response.json();
}
async function refresh() {
  const { notes } = (await api("notes")) as {
    notes: { id: number; text: string }[];
  };
  document.querySelector("#notes")!.replaceChildren(
    ...notes.map((note) => {
      const item = document.createElement("li");
      item.textContent = note.text;
      return item;
    }),
  );
}
document.querySelector("form")!.addEventListener("submit", async (event) => {
  event.preventDefault();
  button.disabled = true;
  error.textContent = "";
  try {
    await api("notes", { text: input.value });
    await refresh();
    input.value = "";
    status.textContent = "Database connected";
  } catch (failure) {
    error.textContent = (failure as Error).message;
    status.textContent = "Database unavailable";
  } finally {
    button.disabled = false;
  }
});
try {
  await api("health");
  await refresh();
  status.textContent = "Database connected";
} catch {
  status.textContent = "Database unavailable";
}
export {};

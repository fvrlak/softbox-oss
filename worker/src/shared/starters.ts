// Revision is pinned when a workspace reserves its first copy. Never upgrade an
// existing app from this catalog, including a partially installed copy.
export const starterCatalog = [
  {
    key: "tasks",
    revision: 1,
    name: "Tasks",
    prompt: "Add projects and group my tasks by project.",
  },
  {
    key: "mini-crm",
    revision: 1,
    name: "Mini CRM",
    prompt: "Show my deals as a kanban board.",
  },
] as const;
export type StarterKey = (typeof starterCatalog)[number]["key"];

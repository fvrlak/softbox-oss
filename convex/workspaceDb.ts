// All existing app functions run against this database view. Apply the tenant
// predicate after index selection but before pagination/first, including writes.
export function workspaceDb(
  db: any,
  workspaceId: string,
  machineId?: string,
  insertMachineId?: string,
): any {
  const scopedQuery = (query: any, table: string): any =>
    new Proxy(query, {
      get(target, property) {
        if (
          ["collect", "first", "unique", "take", "paginate"].includes(
            String(property),
          )
        ) {
          return (...args: any[]) =>
            target
              .filter((q: any) =>
                machineId
                  ? q.and(
                      q.eq(q.field("workspaceId"), workspaceId),
                      q.eq(q.field("machineId"), machineId),
                    )
                  : q.eq(q.field("workspaceId"), workspaceId),
              )
              [property](...args);
        }
        if (
          ["withIndex", "withSearchIndex", "filter", "order"].includes(
            String(property),
          )
        )
          return (...args: any[]) => {
            if (property === "withIndex" && table === "jobs" &&
                ["by_status", "by_status_and_submittedAt"].includes(args[0])) {
              const range = args[1];
              return scopedQuery(target.withIndex("by_workspace_status", (q: any) =>
                range(q.eq("workspaceId", workspaceId))), table);
            }
            return scopedQuery(target[property](...args), table);
          };
        throw new Error("Unsupported scoped database operation.");
      },
    });
  const get = async (id: any) => {
    const doc = await db.get(id);
    if (
      doc &&
      (doc.workspaceId !== workspaceId ||
        (machineId && doc.machineId !== machineId))
    )
      throw new Error("Workspace access denied.");
    return doc;
  };
  return {
    query: (table: string) => scopedQuery(db.query(table), table),
    get,
    normalizeId: db.normalizeId.bind(db),
    insert: async (table: string, value: any) => {
      if (table === "apps") {
        const existing = await db
          .query("apps")
          .withIndex("by_appId", (q: any) => q.eq("appId", value.appId))
          .filter((q: any) => q.eq(q.field("workspaceId"), workspaceId))
          .first();
        if (existing)
          throw new Error("App identity is already bound to a machine.");
      }
      let binding = machineId ?? insertMachineId;
      if (table !== "apps" && value.appId) {
        const app = await db
          .query("apps")
          .withIndex("by_appId", (q: any) => q.eq("appId", value.appId))
          .filter((q: any) => q.eq(q.field("workspaceId"), workspaceId))
          .first();
        if (app) {
          if (machineId && app.machineId !== machineId)
            throw new Error("Machine access denied.");
          binding = app.machineId;
        }
      }
      return db.insert(table, {
        ...value,
        workspaceId,
        ...(binding ? { machineId: binding } : {}),
      });
    },
    patch: async (id: any, value: any) => {
      const doc = await get(id);
      if (!doc) throw new Error("Record not found.");
      return db.patch(id, { ...value, workspaceId, machineId: doc.machineId });
    },
    replace: async (id: any, value: any) => {
      const doc = await get(id);
      if (!doc) throw new Error("Record not found.");
      return db.replace(id, {
        ...value,
        workspaceId,
        machineId: doc.machineId,
      });
    },
    delete: async (id: any) => {
      if (!(await get(id))) throw new Error("Record not found.");
      return db.delete(id);
    },
  };
}

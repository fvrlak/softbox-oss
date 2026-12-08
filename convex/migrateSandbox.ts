import { internalMutation } from './_generated/server';
import { v } from 'convex/values';

// Operator-only replacement: preserve workspace identity, connections and app data.
export const replace = internalMutation({
  args: {workspaceId:v.string(),oldSandboxId:v.string(),newSandboxId:v.string(),operation:v.string()},
  handler: async (ctx,args) => {
    const workspace=await ctx.db.query('workspaces').withIndex('by_workspace',q=>q.eq('workspaceId',args.workspaceId)).unique();
    if(!workspace || workspace.sandboxId!==args.oldSandboxId || workspace.operation!==args.operation || !args.operation.startsWith('deploy:')) throw new Error('Replacement identity or maintenance lock mismatch.');
    if(args.oldSandboxId===args.newSandboxId)throw new Error('Replacement must be a different sandbox.');
    const jobs=await ctx.db.query('jobs').collect();
    if(jobs.some(job=>job.workspaceId===args.workspaceId&&job.status==='running'))throw new Error('Wait for running jobs.');
    await ctx.db.patch(workspace._id,{sandboxId:args.newSandboxId,connectionRevision:workspace.connectionRevision+1});
    await ctx.db.insert('securityEvents',{ownerId:workspace.ownerId,action:'workspace.sandbox.replaced',createdAt:Date.now()});
  },
});

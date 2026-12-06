import type { FastifyInstance } from 'fastify';
import { projectPatchSchema } from '@chq/shared';
import type { ProjectRegistry } from '../driver/registry.js';

export async function driverProjectRoutes(
  app: FastifyInstance,
  registry: ProjectRegistry,
): Promise<void> {
  app.get('/api/driver/projects', async () => ({ projects: registry.list() }));

  app.patch<{ Params: { id: string } }>('/api/driver/projects/:id', async (request, reply) => {
    const body = projectPatchSchema.safeParse(request.body);
    if (!body.success) {
      return reply.code(400).send({ error: body.error.issues.map((i) => i.message).join('; ') });
    }
    try {
      const result = registry.update(request.params.id, body.data);
      if (!result.ok) return reply.code(404).send({ error: 'Project not found' });
      return { project: result.project };
    } catch (err) {
      request.log.error({ err }, 'project registry update failed');
      return reply.code(500).send({ error: err instanceof Error ? err.message : 'Update failed' });
    }
  });
}

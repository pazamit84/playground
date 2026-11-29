import { createPlatform } from '../../platforms/index.ts';
import { ApiError } from '../api-error.ts';
import type { schema } from '../contracts/create-platform.ts';
import type { RouteHandler } from '../types.ts';

export const handler: RouteHandler<typeof schema> = async ({ body, claims, deps }) => {
  const { created, platform } = await createPlatform(
    deps.db,
    { platformId: body.platform_id, name: body.name },
    { sub: claims.sub, role: claims.role },
  );
  if (!created) {
    // A repeat is safe to retry: nothing changed, and the caller learns the platform exists.
    throw new ApiError(409, 'already_exists', `platform ${platform.platformId} already exists`);
  }
  return {
    status: 201,
    body: {
      platform_id: platform.platformId,
      name: platform.name,
      created_at: platform.createdAt.toISOString(),
    },
  };
};

import { createSiteContext, errorResponse, BackendError } from './_qoder/backend.mjs';
import { createStorageClient } from './_qoder/storage.mjs';
import { application } from './routes.mjs';

// 路B 只需要 Storage：不声明数据库依赖，prepare_site 也不带 schemaRef。
const handle = application({ storage: createStorageClient(), BackendError });
Deno.serve(async request => {
  let context;
  try { context = createSiteContext(request); return await handle(context); }
  catch (error) { return errorResponse(error, context?.requestId); }
});

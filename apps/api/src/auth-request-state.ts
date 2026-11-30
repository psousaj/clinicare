export type AuthRequestFailure = {
  status: 429 | 503;
  code: string;
  message: string;
};

const failedAuthRequests = new WeakMap<Request, AuthRequestFailure>();

export function markAuthRequestFailed(request: Request | undefined, failure: AuthRequestFailure) {
  if (request) failedAuthRequests.set(request, failure);
}

export function consumeAuthRequestFailure(request: Request) {
  const failure = failedAuthRequests.get(request);
  failedAuthRequests.delete(request);
  return failure;
}

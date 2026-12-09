type SearchParams = Record<string, string | string[] | undefined>;

function stringParam(value: string | string[] | undefined): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

export function buildDeviceAuthRedirect(params: SearchParams): string | undefined {
  if (params.device_auth !== 'true') return undefined;
  const callbackPort = stringParam(params.callback_port);
  const state = stringParam(params.state);
  const codeChallenge = stringParam(params.code_challenge);
  if (!callbackPort || !state || !codeChallenge) return undefined;

  const query = new URLSearchParams({
    callback_port: callbackPort,
    state,
    code_challenge: codeChallenge,
  });
  return `/auth/device-callback?${query.toString()}`;
}

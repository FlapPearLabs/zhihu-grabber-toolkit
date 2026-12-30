// SPDX-License-Identifier: AGPL-3.0-only
import {
  assertNoCredentialProfile, assertRuntimeQualified, createModelRuntime, declaredCredentialProfileLabel,
  DEFAULT_MODEL_SPEC, ModelRuntimeError,
  parseModelSpec, runtimeIdentityFor, validateBaseUrl,
} from './model-runtime.mjs';

const COMMAND_CODE = 'https://api.commandcode.ai/provider/v1';
const TEXT_APIS = new Set(['openai-completions', 'openai-responses', 'anthropic-messages', 'google-generative-ai']);

// Explicit operator selection is not a new canonical qualification. A model
// name from a plan, checkpoint or web page cannot authorize a different host.
export async function selectResearchRuntime({
  model = null, modelBaseUrl = null, operatorSelected = false, fetchImpl = fetch, usageSink = null, maxAttempts, batchMaxTokens, requestBudget,
} = {}) {
  const spec = model ?? DEFAULT_MODEL_SPEC;
  const parsed = parseModelSpec(spec);
  const requested = { ...runtimeIdentityFor(parsed), customEndpoint: modelBaseUrl };
  const options = { spec, baseUrl: modelBaseUrl, fetchImpl, usageSink, maxAttempts, batchMaxTokens, requestBudget };
  if (!operatorSelected || !model || (model === DEFAULT_MODEL_SPEC && !modelBaseUrl)) {
    assertRuntimeQualified(requested);
    return createModelRuntime(options);
  }
  assertNoCredentialProfile(declaredCredentialProfileLabel());

  if (parsed.provider === 'commandcode') {
    if ((modelBaseUrl && validateBaseUrl(modelBaseUrl) !== COMMAND_CODE) ||
        !/^[a-z0-9-]+\/[A-Za-z0-9][A-Za-z0-9._:/@+-]*$/.test(parsed.modelId)) {
      throw new ModelRuntimeError('runtime_not_qualified', 'Command Code requires commandcode/<provider>/<model-id> at its own endpoint');
    }
    const apiKey = process.env.CMD_API_KEY?.trim();
    if (!apiKey) throw new ModelRuntimeError('credential_unavailable', 'Command Code 需要本机 CMD_API_KEY，未调用模型。');
    return createModelRuntime({ ...options, baseUrl: COMMAND_CODE, apiKey });
  }

  if (modelBaseUrl) {
    // Do not give a custom host credentials intended for a built-in provider.
    const baseUrl = validateBaseUrl(modelBaseUrl);
    const apiKey = process.env.RESEARCH_MODEL_API_KEY?.trim() || null;
    if (!apiKey && !['localhost', '127.0.0.1', '[::1]'].includes(new URL(baseUrl).hostname)) {
      throw new ModelRuntimeError('credential_unavailable', '远程兼容接口需要本机 RESEARCH_MODEL_API_KEY，未调用模型。');
    }
    return createModelRuntime({ ...options, baseUrl, apiKey });
  }

  const { builtinModels } = await import('@earendil-works/pi-ai/providers/all');
  const models = builtinModels();
  const known = models.getProvider(parsed.provider) && models.getModel(parsed.provider, parsed.modelId);
  if (!known || known.id !== parsed.modelId || known.provider !== parsed.provider ||
      !TEXT_APIS.has(known.api) || !known.input.includes('text') || !known.baseUrl?.startsWith('https://')) {
    throw new ModelRuntimeError('runtime_not_qualified', '该模型不在内置文本模型目录中。请检查 --model 或明确指定兼容接口 --base-url。');
  }
  // An old key file in the working directory belongs to the configured
  // default. Other vendors use their own environment or an explicit key.
  return createModelRuntime({ ...options, models,
    apiKey: parsed.provider === 'deepseek' ? undefined : process.env.RESEARCH_MODEL_API_KEY?.trim() || null });
}

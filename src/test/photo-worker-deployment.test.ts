import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const yaml = require('js-yaml');

describe('photo worker production release', () => {
  it('builds, pushes and deploys the same commit with measured capacity and no replacement bindings', () => {
    const config = yaml.load(readFileSync('cloudbuild.photo-worker-deploy.yaml', 'utf8'));
    const [build, push, deploy] = config.steps;
    const image = 'gcr.io/$PROJECT_ID/yebomart-photo-worker:$COMMIT_SHA';
    expect(config.steps).toHaveLength(3);
    expect(build.args).toEqual(['build', '-t', image, 'photo-worker']);
    expect(push.args).toEqual(['push', image]);
    expect(deploy.args).toEqual(expect.arrayContaining([
      'run', 'deploy', 'yebomart-photo-worker-prod', `--image=${image}`,
      '--region=europe-west1', '--cpu=2', '--memory=2Gi', '--concurrency=1',
      '--min-instances=0', '--max-instances=3', '--timeout=120',
    ]));
    expect(deploy.args.some((arg: string) => /^--set-(secrets|env-vars)/.test(arg))).toBe(false);
  });
});

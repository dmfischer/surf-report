# infra: AWS deployment (CDK)

An AWS CDK app (TypeScript) that defines the whole production setup as one CloudFormation stack, `SurfReport`, in `us-east-1`. Everything is in `lib/surf-report-stack.ts`.

```
browser ──► CloudFront ──┬─ /*      ──► S3 site bucket (client/dist; private, Origin Access Control)
                         └─ /api/*  ──► API Gateway HTTP API (20 req/s, burst 40) ──► api Lambda
EventBridge Scheduler, 4 am America/New_York ──► writeup Lambda ──► S3 data bucket (writeup.json, versioned)
CloudWatch alarms (writeup errors, API 5xx) ──► SNS topic ──► optional email
```

- **api Lambda**: the unchanged Express app (`server/src/index.ts`), bundled by esbuild, started by `run.sh` under the [AWS Lambda Web Adapter](https://github.com/awslabs/aws-lambda-web-adapter) layer. Node 22, arm64, 1024 MB, 15 s. It can read `writeup.json` but not the Anthropic key.
- **writeup Lambda**: `server/src/lambda/writeup.ts` (`handler`). Node 22, arm64, 5 min, retried once on error. Reads the key from SSM, writes `writeup.json`.
- Both get `SNAPSHOT_DIR=/var/task/snapshot` with `stations.json`/`buoys.json` from `npm run snapshot` in `server/`, copied in by `scripts/after-bundling.js`.
- No VPC. Logs are kept for 2 weeks.

## Commands

```bash
cd infra
npm ci
npx tsc --noEmit        # type-check
npx cdk synth           # build the CloudFormation template into cdk.out/ (no AWS access needed)
npx cdk diff            # compare with what's deployed (needs credentials)
```

`cdk synth` bundles both Lambdas, so run `npm ci` in `server/` first. It also expects `server/snapshot/` (`npm run snapshot` in `server/`): without it synth prints a warning and the Lambdas download the station lists on every cold start; with `-c requireSnapshot=true` (used by CI) it fails instead.

## One-time manual setup

Do these once per AWS account, with admin credentials on your machine (`aws configure` or `aws sso login`).

### 1. Bootstrap CDK

CDK needs a staging bucket and deploy roles in the account/region:

```bash
cd infra
npx cdk bootstrap aws://<ACCOUNT_ID>/us-east-1
```

### 2. Create the Anthropic API key parameter

The key is never in CDK or in a template. Create it as a SecureString encrypted with the default AWS-managed key (`aws/ssm`):

```bash
aws ssm put-parameter --region us-east-1 \
  --name /surf-report/anthropic-api-key \
  --type SecureString \
  --value "sk-ant-..."
```

To rotate it later, rerun with `--overwrite`. The writeup Lambda reads it on each run.

### 3. Let GitHub Actions deploy (OIDC role)

The workflow logs in to AWS with a short-lived OIDC token instead of stored access keys.

1. IAM → Identity providers → Add provider: OpenID Connect, URL `https://token.actions.githubusercontent.com`, audience `sts.amazonaws.com` (skip if the account already has it).
2. IAM → Roles → Create role → Web identity, that provider, audience `sts.amazonaws.com`. Edit the trust policy so only this repo's `main` branch can use it:
   ```json
   {
     "Version": "2012-10-17",
     "Statement": [{
       "Effect": "Allow",
       "Principal": { "Federated": "arn:aws:iam::<ACCOUNT_ID>:oidc-provider/token.actions.githubusercontent.com" },
       "Action": "sts:AssumeRoleWithWebIdentity",
       "Condition": {
         "StringEquals": {
           "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
           "token.actions.githubusercontent.com:sub": "repo:<OWNER>/surf-report:ref:refs/heads/main"
         }
       }
     }]
   }
   ```
3. Permissions for the role:
   - `sts:AssumeRole` on `arn:aws:iam::<ACCOUNT_ID>:role/cdk-*` (the bootstrap roles do the actual CloudFormation work);
   - `s3:ListBucket`, `s3:PutObject`, `s3:DeleteObject` on the site bucket (`arn:aws:s3:::surfreport-sitebucket*` and `.../*`);
   - `cloudfront:CreateInvalidation` on the distribution.

   The site bucket name and distribution id are only known after the first deploy; until then you can scope the last two to `*` and tighten them afterwards.

### 4. Repository variables

GitHub → Settings → Secrets and variables → Actions → **Variables** (not secrets; neither value is secret):

| Variable | Value |
|---|---|
| `AWS_DEPLOY_ROLE_ARN` | ARN of the role from step 3 |
| `ALARM_EMAIL` | Optional. Address for alarm emails; leave unset for none |

After the first deploy with `ALARM_EMAIL` set, AWS sends a confirmation email; alarms arrive only after you click its link.

## Deploying

Push (or merge) to `main`. `.github/workflows/deploy.yml` then:

1. **test**: server `npm ci` / `npx tsc --noEmit` / `npm test`; client `npm ci` / `npm run lint` / `npm run build`; infra type-check.
2. **deploy**: server `npm ci` + `npm run snapshot`; `cdk deploy --require-approval never -c requireSnapshot=true`; `aws s3 sync` of `client/dist` (hashed `assets/*` with a one-year immutable `Cache-Control`, everything else `no-cache`); CloudFront invalidation of `/index.html`.

The site URL is the `SiteUrl` stack output (CloudFormation console, or the deploy log).

### Deploying by hand

From Linux, macOS or WSL (not plain Windows; see below), with credentials for the account:

```bash
(cd server && npm ci && npm run snapshot)
(cd client && npm ci && npm run build)
cd infra && npm ci
npx cdk deploy -c requireSnapshot=true [-c alarmEmail=you@example.com] --outputs-file cdk-outputs.json
# then run the three commands from the workflow's "Upload site" step
```

## Design decisions

- **The site is uploaded by CI, not CDK's `BucketDeployment`.** `BucketDeployment` would need `client/dist` to exist for every `cdk synth`/`diff`, and runs a helper Lambda to copy the files. A plain `aws s3 sync` in the workflow is easier to follow, lets `index.html` and the hashed assets get different `Cache-Control` headers in two commands, and keeps old assets around for browsers still on the previous `index.html`.
- **CloudFront honours `Cache-Control`.** Site: each object's header (set by the sync). API: the server's per-route header, query string in the cache key, not cached when the server sends none. The `Host` header isn't forwarded to API Gateway (it routes by host).
- **Lambda Web Adapter instead of a handler wrapper.** The Express app runs exactly as in development. `AWS_LAMBDA_EXEC_WRAPPER=/opt/bootstrap` makes Lambda start the adapter, which executes the function's handler file, `run.sh` (`exec node index.js`), waits for `GET /health`, then forwards each API Gateway event to `localhost:3001` as a normal HTTP request.
- **`run.sh` must be executable**, and Windows can't set the exec bit on files CDK zips. That's why deploys run on Linux (CI) or WSL; a deploy from plain Windows would fail at cold start with "permission denied".
- **`zipcodes` and `@photostructure/tz-lookup` are bundled normally** (not `nodeModules`): their data is in `.js` files loaded with static `require()` (zipcodes' `lib/codes.js` is a 5 MB object literal, tz-lookup's `tz.js` embeds its table), so esbuild inlines them. The api bundle is ~9 MB.
- **`@aws-sdk/*` is not bundled** (NodejsFunction's default): the Node 22 runtime ships AWS SDK v3.
- **Missing snapshot warns locally, fails in CI.** The server falls back to a live fetch when the snapshot is missing, so it isn't fatal, but production shouldn't silently ship without it.
- **Buckets are retained** on `cdk destroy` (delete them by hand); log groups are deleted.
- **Alarms**: writeup Lambda `Errors ≥ 1` in 5 minutes; API `5xx ≥ 5` in 5 minutes (so one transient error doesn't email you). Missing data counts as OK.
- **Retries**: the writeup Lambda retries once on error (each retry is another paid model call). The schedule's own retries only cover failing to deliver the invocation.
- **Updating the Web Adapter**: bump `WEB_ADAPTER_LAYER_VERSION` in the stack after checking the project's releases.

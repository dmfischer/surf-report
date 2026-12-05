// The whole surf report in one CloudFormation stack.
//
//   browser ──► CloudFront ──┬─ /*      ──► S3 site bucket (client/dist, private, via OAC)
//                            └─ /api/*  ──► API Gateway HTTP API ──► "api" Lambda (Express app)
//                                                                      │ reads writeup.json
//   EventBridge Scheduler (4 am New York) ──► "writeup" Lambda ──► S3 data bucket (writeup.json)
//                                               │ reads the Anthropic key from SSM Parameter Store
//   CloudWatch alarms (writeup errors, API 5xx) ──► SNS topic ──► optional email
//
// Constructs are created in that order below. "Grant" methods and PolicyStatements add the IAM
// permissions each Lambda needs (least privilege: each gets only what it uses).
import * as fs from "fs";
import * as path from "path";
import { Annotations, CfnOutput, Duration, RemovalPolicy, Stack, StackProps, TimeZone } from "aws-cdk-lib";
import { Construct } from "constructs";
import * as apigw from "aws-cdk-lib/aws-apigatewayv2";
import { HttpLambdaIntegration } from "aws-cdk-lib/aws-apigatewayv2-integrations";
import * as cloudfront from "aws-cdk-lib/aws-cloudfront";
import * as origins from "aws-cdk-lib/aws-cloudfront-origins";
import * as cloudwatch from "aws-cdk-lib/aws-cloudwatch";
import * as cwActions from "aws-cdk-lib/aws-cloudwatch-actions";
import * as iam from "aws-cdk-lib/aws-iam";
import * as lambda from "aws-cdk-lib/aws-lambda";
import * as nodejs from "aws-cdk-lib/aws-lambda-nodejs";
import * as logs from "aws-cdk-lib/aws-logs";
import * as s3 from "aws-cdk-lib/aws-s3";
import * as scheduler from "aws-cdk-lib/aws-scheduler";
import * as schedulerTargets from "aws-cdk-lib/aws-scheduler-targets";
import * as sns from "aws-cdk-lib/aws-sns";
import * as snsSubs from "aws-cdk-lib/aws-sns-subscriptions";

// ---- Names shared with the server code (the agreed env-var contract) ----
const WRITEUP_KEY = "writeup.json";
/** Created by hand (see README), never by CDK, so the secret never appears in a template. */
const ANTHROPIC_API_KEY_PARAM = "/surf-report/anthropic-api-key";
/** Lambda unzips the code into /var/task; after-bundling.js copies server/snapshot/ there. */
const SNAPSHOT_DIR = "/var/task/snapshot";
/** The Express app listens here (server/src/index.ts); the Web Adapter forwards requests to it. */
const API_PORT = "3001";

/**
 * AWS Lambda Web Adapter (https://github.com/awslabs/aws-lambda-web-adapter), arm64 build.
 * Published by AWS in account 753240598075; check the project's README for newer versions.
 */
const WEB_ADAPTER_LAYER_VERSION = 30;

// ---- Paths on the machine running `cdk synth` ----
const REPO_ROOT = path.join(__dirname, "..", "..");
const SERVER_DIR = path.join(REPO_ROOT, "server");
const AFTER_BUNDLING_SCRIPT = path.join(__dirname, "..", "scripts", "after-bundling.js");

export class SurfReportStack extends Stack {
  constructor(scope: Construct, id: string, props?: StackProps) {
    super(scope, id, props);

    this.checkSnapshot();

    // ======================================================================================
    // S3 buckets
    // ======================================================================================

    // The built React app. Private: only CloudFront may read it (Origin Access Control, below).
    // The files are uploaded by the GitHub Actions workflow (`aws s3 sync`), not by CDK; see README.
    const siteBucket = new s3.Bucket(this, "SiteBucket", {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      // RETAIN: `cdk destroy` leaves the bucket (and its files) behind rather than failing on a
      // non-empty bucket. Delete it by hand if you really tear the stack down.
      removalPolicy: RemovalPolicy.RETAIN,
    });

    // Holds writeup.json. Versioning keeps every previous write-up, so a bad one can be rolled
    // back by restoring an older version. Old versions expire after 90 days to keep it tidy.
    const dataBucket = new s3.Bucket(this, "DataBucket", {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      versioned: true,
      lifecycleRules: [{ noncurrentVersionExpiration: Duration.days(90) }],
      removalPolicy: RemovalPolicy.RETAIN,
    });

    // ======================================================================================
    // Lambda functions
    // ======================================================================================

    // Settings shared by both functions. NodejsFunction bundles the TypeScript entry file and
    // everything it imports into one index.js with esbuild (installed in infra/, so no Docker).
    const commonProps = {
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.ARM_64, // Graviton: ~20% cheaper per GB-second than x86.
      projectRoot: SERVER_DIR,
      depsLockFilePath: path.join(SERVER_DIR, "package-lock.json"),
    };
    const commonEnv = {
      SNAPSHOT_DIR,
      WRITEUP_BUCKET: dataBucket.bucketName,
      WRITEUP_KEY,
    };
    // esbuild options. By default NodejsFunction leaves `@aws-sdk/*` out of the bundle because the
    // Node 22 runtime already includes AWS SDK v3 (the server uses client-s3 and client-ssm).
    //
    // zipcodes and @photostructure/tz-lookup ship their data as plain .js files loaded with static
    // require() (zipcodes/lib/codes.js is a 5 MB object literal; tz-lookup's tz.js embeds its
    // lookup table), not with fs reads at runtime. So esbuild inlines them like any other module
    // and they don't need `nodeModules` (which would install them next to the bundle instead).
    const bundling = (kind: "api" | "writeup"): nodejs.BundlingOptions => ({
      target: "node22",
      sourceMap: true, // Paired with --enable-source-maps so stack traces show .ts lines.
      commandHooks: {
        beforeBundling: () => [],
        beforeInstall: () => [],
        // Adds snapshot/ (both functions) and run.sh (api only). See scripts/after-bundling.js.
        afterBundling: (_inputDir: string, outputDir: string) => [
          `node "${AFTER_BUNDLING_SCRIPT}" "${SERVER_DIR}" "${outputDir}" ${kind}`,
        ],
      },
    });

    // ---- api: the Express app, unchanged, behind the Lambda Web Adapter ----
    // The adapter (a Lambda layer) lets an ordinary HTTP server run in Lambda. Our bundle is the
    // whole server (server/src/index.ts calls app.listen); run.sh starts it. Details are in
    // scripts/after-bundling.js. The handler setting is "run.sh": NodejsFunction keeps a handler
    // that contains a "." as-is instead of turning it into "index.<handler>".
    const webAdapterLayer = lambda.LayerVersion.fromLayerVersionArn(
      this,
      "WebAdapterLayer",
      `arn:aws:lambda:${this.region}:753240598075:layer:LambdaAdapterLayerArm64:${WEB_ADAPTER_LAYER_VERSION}`,
    );

    const apiFunction = new nodejs.NodejsFunction(this, "ApiFunction", {
      ...commonProps,
      description: "Surf report Express API (via AWS Lambda Web Adapter)",
      entry: path.join(SERVER_DIR, "src", "index.ts"),
      handler: "run.sh",
      memorySize: 1024, // More memory also means more CPU: faster cold starts and JSON work.
      timeout: Duration.seconds(15), // Spot conditions make several external calls (10 s timeouts each, in parallel).
      layers: [webAdapterLayer],
      environment: {
        ...commonEnv,
        AWS_LAMBDA_EXEC_WRAPPER: "/opt/bootstrap", // Run the adapter instead of the Node runtime's own loop.
        AWS_LWA_PORT: API_PORT, // Where the adapter sends requests...
        PORT: API_PORT, // ...and where the server listens, if it reads PORT.
        AWS_LWA_READINESS_CHECK_PATH: "/health", // The adapter waits for this to answer before the first request.
      },
      bundling: bundling("api"),
      logGroup: new logs.LogGroup(this, "ApiLogs", {
        retention: logs.RetentionDays.TWO_WEEKS,
        removalPolicy: RemovalPolicy.DESTROY,
      }),
    });

    // ---- writeup: generates the weekly outlook once a day ----
    const writeupFunction = new nodejs.NodejsFunction(this, "WriteupFunction", {
      ...commonProps,
      description: "Generates the weekly surf write-up with Claude and saves it to S3",
      entry: path.join(SERVER_DIR, "src", "lambda", "writeup.ts"),
      handler: "handler", // -> "index.handler": the exported `handler` function in the bundle.
      memorySize: 1024,
      timeout: Duration.minutes(5), // Fetches conditions for every spot, then waits for the model.
      // Scheduler invokes asynchronously. If the run throws, Lambda retries it once (each retry
      // is another paid model call, so not more than that).
      retryAttempts: 1,
      environment: {
        ...commonEnv,
        ANTHROPIC_API_KEY_PARAM,
      },
      bundling: bundling("writeup"),
      logGroup: new logs.LogGroup(this, "WriteupLogs", {
        retention: logs.RetentionDays.TWO_WEEKS,
        removalPolicy: RemovalPolicy.DESTROY,
      }),
    });

    // ---- IAM permissions ----
    const writeupObjectArn = dataBucket.arnForObjects(WRITEUP_KEY);
    // s3:ListBucket on the bucket itself (not an object) lets S3 answer "NoSuchKey" for a missing
    // writeup.json; without it S3 answers "AccessDenied", which the server would log as an error
    // on every request until the first write-up exists.
    const listDataBucket = new iam.PolicyStatement({
      actions: ["s3:ListBucket"],
      resources: [dataBucket.bucketArn],
    });

    // api: read-only, and deliberately NO access to the Anthropic key.
    apiFunction.addToRolePolicy(new iam.PolicyStatement({ actions: ["s3:GetObject"], resources: [writeupObjectArn] }));
    apiFunction.addToRolePolicy(listDataBucket);

    // writeup: read + write writeup.json, and read the API key.
    writeupFunction.addToRolePolicy(
      new iam.PolicyStatement({ actions: ["s3:GetObject", "s3:PutObject"], resources: [writeupObjectArn] }),
    );
    writeupFunction.addToRolePolicy(listDataBucket);
    writeupFunction.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["ssm:GetParameter"],
        // Parameter ARNs drop the leading "/" of the name: ...:parameter/surf-report/anthropic-api-key
        resources: [this.formatArn({ service: "ssm", resource: "parameter", resourceName: ANTHROPIC_API_KEY_PARAM.slice(1) })],
      }),
    );
    // No kms:Decrypt needed: the SecureString uses the AWS-managed key (aws/ssm), whose key policy
    // already lets SSM decrypt for any principal in the account that may call ssm:GetParameter.
    // If you switch to a customer-managed KMS key, grant kms:Decrypt on that key here.

    // ======================================================================================
    // HTTP API (API Gateway v2)
    // ======================================================================================

    // An HTTP API is the cheaper, simpler flavour of API Gateway. Every path and method goes to
    // the api Lambda ($default route); Express does the routing, just like locally.
    const httpApi = new apigw.HttpApi(this, "HttpApi", {
      description: "Surf report API (reached through CloudFront at /api/*)",
      defaultIntegration: new HttpLambdaIntegration("ApiIntegration", apiFunction),
      createDefaultStage: false, // Created below, so we can set throttling on it.
    });
    // The "$default" stage is served at the API's root URL (no /prod prefix in paths).
    // Throttling caps the request rate so a runaway client can't run up the Lambda bill.
    httpApi.addStage("DefaultStage", {
      stageName: "$default",
      autoDeploy: true,
      throttle: { rateLimit: 20, burstLimit: 40 },
    });

    // ======================================================================================
    // CloudFront: one domain for the site and the API (so the browser sees no CORS)
    // ======================================================================================

    // Site files: cache as long as each file's own Cache-Control header says. The deploy uploads
    // index.html with "no-cache" (always revalidated, so a new deploy shows up immediately) and
    // the hashed assets/* with a one-year "immutable" max-age (a new build gets new file names).
    const siteCachePolicy = new cloudfront.CachePolicy(this, "SiteCachePolicy", {
      comment: "Surf report site: honour each object's Cache-Control",
      minTtl: Duration.seconds(0),
      defaultTtl: Duration.days(1), // Only for files uploaded without Cache-Control.
      maxTtl: Duration.days(365),
      enableAcceptEncodingGzip: true,
      enableAcceptEncodingBrotli: true,
    });

    // API: query strings are part of the cache key (/api/spots?zip=02882 vs ?zip=02879), and the
    // server's per-route Cache-Control decides how long CloudFront keeps a response. A response
    // without Cache-Control isn't cached (defaultTtl 0).
    const apiCachePolicy = new cloudfront.CachePolicy(this, "ApiCachePolicy", {
      comment: "Surf report API: cache key includes query strings; honour origin Cache-Control",
      queryStringBehavior: cloudfront.CacheQueryStringBehavior.all(),
      headerBehavior: cloudfront.CacheHeaderBehavior.none(),
      cookieBehavior: cloudfront.CacheCookieBehavior.none(),
      minTtl: Duration.seconds(0),
      defaultTtl: Duration.seconds(0),
      maxTtl: Duration.days(1),
      enableAcceptEncodingGzip: true,
      enableAcceptEncodingBrotli: true,
    });

    // The API's hostname, e.g. abc123.execute-api.us-east-1.amazonaws.com. CloudFront origins
    // take a bare domain name, not a URL.
    const apiDomain = `${httpApi.apiId}.execute-api.${this.region}.amazonaws.com`;

    const distribution = new cloudfront.Distribution(this, "Distribution", {
      comment: "Surf report",
      defaultRootObject: "index.html",
      priceClass: cloudfront.PriceClass.PRICE_CLASS_100, // North America + Europe edges only: cheapest.
      defaultBehavior: {
        // withOriginAccessControl also adds a bucket policy allowing only this distribution to read.
        origin: origins.S3BucketOrigin.withOriginAccessControl(siteBucket),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        cachePolicy: siteCachePolicy,
        compress: true,
      },
      additionalBehaviors: {
        "/api/*": {
          origin: new origins.HttpOrigin(apiDomain, {
            protocolPolicy: cloudfront.OriginProtocolPolicy.HTTPS_ONLY,
          }),
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
          allowedMethods: cloudfront.AllowedMethods.ALLOW_GET_HEAD_OPTIONS,
          cachePolicy: apiCachePolicy,
          // Forward the query string and viewer headers, but NOT the Host header: API Gateway
          // routes by Host and would reject our CloudFront domain name.
          originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
          compress: true,
        },
      },
    });

    // ======================================================================================
    // Daily schedule for the write-up
    // ======================================================================================

    // EventBridge Scheduler (not the older EventBridge rules) supports a time zone, so "4 am"
    // stays 4 am New York time across daylight saving changes. Matches REFRESH_HOURS in the server.
    new scheduler.Schedule(this, "WriteupSchedule", {
      description: "Generate the weekly surf write-up every day at 4 am New York time",
      schedule: scheduler.ScheduleExpression.expression("cron(0 4 * * ? *)", TimeZone.AMERICA_NEW_YORK),
      // The target creates an IAM role that lets Scheduler invoke this one function.
      // These retries only cover failing to *deliver* the invocation (e.g. throttling); errors
      // inside the function are retried by the function's own retryAttempts above.
      target: new schedulerTargets.LambdaInvoke(writeupFunction, {
        retryAttempts: 2,
        maxEventAge: Duration.hours(1),
      }),
    });

    // ======================================================================================
    // Alarms
    // ======================================================================================

    const alarmTopic = new sns.Topic(this, "AlarmTopic", { displayName: "Surf report alarms" });
    // Optional email: `cdk deploy -c alarmEmail=you@example.com`. Context keeps addresses out of
    // the code. AWS emails a confirmation link that must be clicked before alerts arrive.
    const alarmEmail: unknown = this.node.tryGetContext("alarmEmail");
    if (typeof alarmEmail === "string" && alarmEmail !== "") {
      alarmTopic.addSubscription(new snsSubs.EmailSubscription(alarmEmail));
    }
    const notify = new cwActions.SnsAction(alarmTopic);

    // Any failed write-up run (including the retry) alarms. "Missing data" (the function didn't
    // run in that period) counts as OK, otherwise the alarm would sit in INSUFFICIENT_DATA.
    const writeupErrors = new cloudwatch.Alarm(this, "WriteupErrorsAlarm", {
      alarmDescription: "The write-up Lambda failed (check its logs in CloudWatch)",
      metric: writeupFunction.metricErrors({ period: Duration.minutes(5), statistic: "Sum" }),
      threshold: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      evaluationPeriods: 1,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });
    writeupErrors.addAlarmAction(notify);

    // 5xx responses from the HTTP API: Express's 500s, Lambda crashes or timeouts. A handful in
    // 5 minutes rather than 1, so a single transient failure doesn't page anyone.
    const api5xx = new cloudwatch.Alarm(this, "Api5xxAlarm", {
      alarmDescription: "The API returned 5 or more 5xx responses in 5 minutes",
      metric: httpApi.metricServerError({ period: Duration.minutes(5), statistic: "Sum" }),
      threshold: 5,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      evaluationPeriods: 1,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });
    api5xx.addAlarmAction(notify);

    // ======================================================================================
    // Outputs (printed by `cdk deploy`; the workflow reads them to upload the site)
    // ======================================================================================
    new CfnOutput(this, "SiteUrl", { value: `https://${distribution.distributionDomainName}` });
    new CfnOutput(this, "SiteBucketName", { value: siteBucket.bucketName });
    new CfnOutput(this, "DataBucketName", { value: dataBucket.bucketName });
    new CfnOutput(this, "DistributionId", { value: distribution.distributionId });
  }

  /**
   * The snapshot (server/snapshot/stations.json, buoys.json) comes from `npm run snapshot` in
   * server/. Without it the Lambdas still work but download the station lists on every cold start,
   * so by default synth only warns. CI passes `-c requireSnapshot=true` to make it an error, so a
   * deploy never silently ships without it.
   */
  private checkSnapshot(): void {
    const dir = path.join(SERVER_DIR, "snapshot");
    const missing = ["stations.json", "buoys.json"].filter((f) => !fs.existsSync(path.join(dir, f)));
    if (missing.length === 0) return;

    const message =
      `server/snapshot/ is missing ${missing.join(", ")}. Run \`npm run snapshot\` in server/ first; ` +
      "otherwise the Lambdas fetch the station lists live on every cold start.";
    const required = this.node.tryGetContext("requireSnapshot");
    if (required === true || required === "true") {
      throw new Error(message);
    }
    Annotations.of(this).addWarningV2("surf-report:missing-snapshot", message);
  }
}

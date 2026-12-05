// Entry point of the CDK app (cdk.json runs it with tsx). A CDK "app" is a tree of constructs;
// `cdk synth` runs this file and turns the tree into CloudFormation templates in cdk.out/.
import { App } from "aws-cdk-lib";
import { SurfReportStack } from "../lib/surf-report-stack";

const app = new App();

new SurfReportStack(app, "SurfReport", {
  // Region is fixed: the Lambda Web Adapter layer ARN and EventBridge Scheduler are per region.
  // The account comes from your AWS credentials at deploy time (CDK_DEFAULT_ACCOUNT); when it's
  // unset (e.g. `cdk synth` without credentials) the template is simply account-agnostic.
  env: { account: process.env.CDK_DEFAULT_ACCOUNT, region: "us-east-1" },
  description: "Surf report: CloudFront + S3 site, HTTP API + Lambda, scheduled weekly write-up",
});

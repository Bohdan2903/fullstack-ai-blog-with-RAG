# Parameter Store layout
#   /<project>/deploy/*  where and how to deploy (written here, read by the workflow and the server)
#   /<project>/env/*     the API container's environment (api.env on the server)

resource "aws_ssm_parameter" "deploy" {
  for_each = {
    instance_id  = aws_instance.app.id
    public_url   = local.public_url
    registry     = local.registry
    site_address = local.site_address
    log_group    = aws_cloudwatch_log_group.app.name
  }

  name  = "${local.ssm_prefix}/deploy/${each.key}"
  type  = "String"
  value = each.value
}

resource "aws_ssm_parameter" "app_setting" {
  for_each = var.app_settings

  name  = "${local.ssm_prefix}/env/${each.key}"
  type  = "String"
  value = each.value
}

# The site's public origin, for links in mails and the Google redirect URI.
resource "aws_ssm_parameter" "app_url" {
  name  = "${local.ssm_prefix}/env/APP_URL"
  type  = "String"
  value = local.public_url
}

# Pictures in the S3 bucket (src/shared/storage/index.ts).
resource "aws_ssm_parameter" "storage" {
  for_each = {
    FILE_STORAGE = "s3"
    S3_BUCKET    = aws_s3_bucket.uploads.bucket
    S3_REGION    = var.region
  }

  name  = "${local.ssm_prefix}/env/${each.key}"
  type  = "String"
  value = each.value
}

# Placeholders only. The real values are set outside Terraform, so they never land in the state:
#   aws ssm put-parameter --overwrite --type SecureString --name /posts-ai/env/DB_URL --value '...'
# deploy.sh refuses to deploy while any of them is still CHANGE_ME.
#
# Optional features stay out of Terraform, so a missing value turns the feature off instead of
# blocking deploys. Add them with put-parameter when wanted (deploy.sh reads all of /env):
#   mail (Gmail):  SMTP_USER (String), SMTP_PASS (SecureString, an app password), MAIL_FROM (optional)
#   Google:        GOOGLE_CLIENT_ID (String), GOOGLE_CLIENT_SECRET (SecureString)
resource "aws_ssm_parameter" "app_secret" {
  for_each = var.app_secrets

  name  = "${local.ssm_prefix}/env/${each.key}"
  type  = "SecureString"
  value = "CHANGE_ME"

  lifecycle {
    ignore_changes = [value]
  }
}

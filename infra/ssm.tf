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

# Placeholders only. The real values are set outside Terraform, so they never land in the state:
#   aws ssm put-parameter --overwrite --type SecureString --name /posts-ai/env/DB_URL --value '...'
# deploy.sh refuses to deploy while any of them is still CHANGE_ME.
resource "aws_ssm_parameter" "app_secret" {
  for_each = var.app_secrets

  name  = "${local.ssm_prefix}/env/${each.key}"
  type  = "SecureString"
  value = "CHANGE_ME"

  lifecycle {
    ignore_changes = [value]
  }
}

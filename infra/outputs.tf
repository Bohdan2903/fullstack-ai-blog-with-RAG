output "public_url" {
  description = "The demo."
  value       = local.public_url
}

output "public_ip" {
  description = "Add it to MongoDB Atlas > Network Access; the domain's A record points here."
  value       = aws_eip.app.public_ip
}

output "instance_id" {
  description = "Shell: aws ssm start-session --target <id>"
  value       = aws_instance.app.id
}

output "github_deploy_role_arn" {
  description = "Assumed by .github/workflows/deploy.yml through OIDC."
  value       = aws_iam_role.github_deploy.arn
}

output "ecr_repositories" {
  value = { for k, r in aws_ecr_repository.app : k => r.repository_url }
}

output "secrets_to_set" {
  description = "SecureString placeholders to fill with aws ssm put-parameter."
  value       = [for p in aws_ssm_parameter.app_secret : p.name]
}

output "uploads_bucket" {
  description = "S3 bucket for post pictures"
  value       = aws_s3_bucket.uploads.bucket
}

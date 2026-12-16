variable "project" {
  description = "Name prefix for every resource, ECR repository and SSM parameter."
  type        = string
  default     = "posts-ai"
}

variable "region" {
  type    = string
  default = "eu-north-1"
}

variable "github_repo" {
  description = "owner/name of the GitHub repository allowed to deploy (OIDC trust)."
  type        = string
  default     = "Bohdan2903/fullstack-ai-blog-with-RAG"
}

variable "github_oidc_subject_prefix" {
  description = <<-EOT
    Start of the "sub" claim in GitHub's OIDC tokens for this repository. The repository uses
    immutable subjects (owner and repo ids next to the names, so a renamed or re-created repo with
    the same name cannot deploy). Look it up with:
    curl https://api.github.com/repos/<owner>/<repo>/actions/oidc/customization/sub
  EOT
  type        = string
  default     = "repo:Bohdan2903@60233721/fullstack-ai-blog-with-RAG@1497748697"
}

variable "deploy_branch" {
  description = "Only workflows running on this branch can assume the deploy role."
  type        = string
  default     = "master"
}

variable "instance_type" {
  description = "Free-plan eligible and the cheapest one: 2 vCPU (burstable), 1 GB RAM, arm64."
  type        = string
  default     = "t4g.micro"
}

variable "root_volume_gb" {
  type    = number
  default = 20
}

variable "compose_version" {
  description = "Docker Compose plugin release installed on the instance (AL2023 has none in dnf)."
  type        = string
  default     = "v5.8.1"
}

variable "domain" {
  description = "Public host name pointing at the Elastic IP. Caddy gets a Let's Encrypt certificate for it. Empty: plain HTTP on the IP."
  type        = string
  default     = "bohdan29-blog.duckdns.org"
}

variable "app_settings" {
  description = "Non-secret app environment, stored as plain SSM parameters under /<project>/env/."
  type        = map(string)
  default = {
    LLM_PROVIDER             = "gemini"
    GEMINI_MODEL             = "gemini-flash-lite-latest"
    AI_RATE_LIMIT_PER_MINUTE = "10"
    # Spending guards (src/modules/ai/usageGuard.ts). AI_ENABLED is the kill switch: set "false"
    # and re-run the Deploy workflow to pause the AI routes.
    AI_ENABLED                = "true"
    AI_DAILY_LIMIT            = "100"
    AI_USER_DAILY_LIMIT       = "20"
    AI_QUOTA_COOLDOWN_SECONDS = "600"
    # 16000 is a thinking budget for Claude; Gemini Flash-Lite answers fit easily in 2048.
    AI_MAX_TOKENS = "2048"
  }
}

variable "app_secrets" {
  description = "Secret app environment. Terraform creates placeholders only; set real values with aws ssm put-parameter (they never enter the state)."
  type        = set(string)
  # DATABASE_URL: PostgreSQL for users (Neon). JWT_SECRET: at least 32 random characters.
  default = ["DB_URL", "GEMINI_API_KEY", "DATABASE_URL", "JWT_SECRET"]
}

variable "log_retention_days" {
  type    = number
  default = 14
}

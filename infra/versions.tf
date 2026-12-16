terraform {
  required_version = ">= 1.10"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }

  # State lives in S3 (created once by bootstrap-state.sh). use_lockfile is S3-native locking
  # (Terraform 1.10+), so no DynamoDB table is needed.
  backend "s3" {
    bucket       = "posts-ai-tfstate-325365226052"
    key          = "posts-ai/terraform.tfstate"
    region       = "eu-north-1"
    encrypt      = true
    use_lockfile = true
  }
}

provider "aws" {
  region = var.region

  default_tags {
    tags = {
      Project   = var.project
      ManagedBy = "terraform"
      Repo      = var.github_repo
    }
  }
}

data "aws_caller_identity" "current" {}
data "aws_region" "current" {}

locals {
  account_id = data.aws_caller_identity.current.account_id
  registry   = "${local.account_id}.dkr.ecr.${var.region}.amazonaws.com"
  ssm_prefix = "/${var.project}"

  # With a domain Caddy serves HTTPS on it (and redirects HTTP); without one, HTTP on the IP.
  site_address = var.domain != "" ? var.domain : ":80"
  public_url   = var.domain != "" ? "https://${var.domain}" : "http://${aws_eip.app.public_ip}"
}

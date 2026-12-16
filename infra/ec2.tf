# One small EC2 instance runs both containers (api + web/Caddy) with Docker Compose.
# No SSH: shell access and deploys go through SSM (Session Manager, Run Command).

data "aws_ssm_parameter" "al2023_arm64" {
  name = "/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-arm64"
}

data "aws_vpc" "default" {
  default = true
}

data "aws_subnet" "app" {
  vpc_id            = data.aws_vpc.default.id
  availability_zone = "${var.region}a"
  default_for_az    = true
}

resource "aws_security_group" "app" {
  name        = "${var.project}-web"
  description = "HTTP and HTTPS from anywhere; no SSH"
  vpc_id      = data.aws_vpc.default.id
}

resource "aws_vpc_security_group_ingress_rule" "web" {
  for_each = toset(["80", "443"])

  security_group_id = aws_security_group.app.id
  description       = "Port ${each.key} (Caddy)"
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "tcp"
  from_port         = tonumber(each.key)
  to_port           = tonumber(each.key)
}

resource "aws_vpc_security_group_egress_rule" "all" {
  security_group_id = aws_security_group.app.id
  description       = "Outbound: ECR, SSM, MongoDB Atlas, LLM APIs"
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "-1"
}

resource "aws_instance" "app" {
  ami                    = data.aws_ssm_parameter.al2023_arm64.insecure_value
  instance_type          = var.instance_type
  subnet_id              = data.aws_subnet.app.id
  vpc_security_group_ids = [aws_security_group.app.id]
  iam_instance_profile   = aws_iam_instance_profile.app.name

  user_data = templatefile("${path.module}/user_data.sh.tftpl", {
    compose_version = var.compose_version
  })

  # "standard" credits: a CPU-heavy burst is throttled instead of billed (t4g defaults to "unlimited").
  credit_specification {
    cpu_credits = "standard"
  }

  # IMDSv2 only (a session token from a PUT request, which SSRF through a plain GET cannot get).
  # Two hops: the API container needs the instance role's credentials for the S3 bucket; with one
  # hop the token response never reaches a container. The cost: code running in a container can
  # use the role (pull images, the SSM agent's calls, read this app's SSM parameters, which the
  # container already has as its env, write its logs, read and write the pictures bucket), so keep
  # the role this narrow.
  metadata_options {
    http_tokens                 = "required"
    http_put_response_hop_limit = 2
  }

  root_block_device {
    volume_type           = "gp3"
    volume_size           = var.root_volume_gb
    encrypted             = true
    delete_on_termination = true
  }

  tags = {
    Name = var.project
  }

  # A newer AMI or edited bootstrap script must not replace the running server on the next apply.
  lifecycle {
    ignore_changes = [ami, user_data]
  }
}

# Fixed public IP that survives stop/start; this is the address of the demo.
resource "aws_eip" "app" {
  domain   = "vpc"
  instance = aws_instance.app.id

  tags = {
    Name = var.project
  }
}

resource "aws_cloudwatch_log_group" "app" {
  name              = "/${var.project}/app"
  retention_in_days = var.log_retention_days
}

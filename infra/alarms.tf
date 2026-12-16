# E-mail alerts: CloudWatch alarms -> SNS topic -> e-mail.
#
# The address stays out of the repository: put it in Parameter Store once, then terraform apply.
#   aws ssm put-parameter --type String --name /posts-ai/alerts/email --value 'you@example.com'
# AWS then sends a "Subscription Confirmation" mail: until its link is clicked, no alert arrives.
# Without the parameter the alarms exist and only the e-mail subscription is missing.

data "aws_ssm_parameters_by_path" "alerts" {
  path = "${local.ssm_prefix}/alerts"
}

resource "aws_sns_topic" "alerts" {
  name = "${var.project}-alerts"
}

resource "aws_sns_topic_subscription" "alerts_email" {
  count     = length(data.aws_ssm_parameters_by_path.alerts.names)
  topic_arn = aws_sns_topic.alerts.arn
  protocol  = "email"
  endpoint  = data.aws_ssm_parameters_by_path.alerts.values[count.index]
}

locals {
  instance_dimensions = { InstanceId = aws_instance.app.id }
}

# AWS hardware or network under the instance failed: move it to healthy hardware (same id, IP,
# volumes), and say so.
resource "aws_cloudwatch_metric_alarm" "system_check" {
  alarm_name          = "${var.project}-system-check"
  alarm_description   = "AWS-side failure under the instance; EC2 recovers it automatically."
  namespace           = "AWS/EC2"
  metric_name         = "StatusCheckFailed_System"
  dimensions          = local.instance_dimensions
  statistic           = "Maximum"
  period              = 60
  evaluation_periods  = 2
  threshold           = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  alarm_actions       = [aws_sns_topic.alerts.arn, "arn:aws:automate:${var.region}:ec2:recover"]
  ok_actions          = [aws_sns_topic.alerts.arn]
}

# The operating system stopped answering (out of memory, kernel, full disk): reboot it.
resource "aws_cloudwatch_metric_alarm" "instance_check" {
  alarm_name          = "${var.project}-instance-check"
  alarm_description   = "The instance's OS does not answer; EC2 reboots it."
  namespace           = "AWS/EC2"
  metric_name         = "StatusCheckFailed_Instance"
  dimensions          = local.instance_dimensions
  statistic           = "Maximum"
  period              = 60
  evaluation_periods  = 3
  threshold           = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  alarm_actions       = [aws_sns_topic.alerts.arn, "arn:aws:automate:${var.region}:ec2:reboot"]
  ok_actions          = [aws_sns_topic.alerts.arn]
}

# 15 minutes above 80%: with standard CPU credits a t4g.micro is then throttled to its baseline.
resource "aws_cloudwatch_metric_alarm" "cpu_high" {
  alarm_name          = "${var.project}-cpu-high"
  alarm_description   = "CPU above 80% for 15 minutes."
  namespace           = "AWS/EC2"
  metric_name         = "CPUUtilization"
  dimensions          = local.instance_dimensions
  statistic           = "Average"
  period              = 300
  evaluation_periods  = 3
  threshold           = 80
  comparison_operator = "GreaterThanThreshold"
  alarm_actions       = [aws_sns_topic.alerts.arn]
  ok_actions          = [aws_sns_topic.alerts.arn]
}

# Metrics from the container logs (/posts-ai/app). They cost nothing while nothing matches.
resource "aws_cloudwatch_log_metric_filter" "api_errors" {
  name           = "api-errors"
  log_group_name = aws_cloudwatch_log_group.app.name
  # The API's error handler logs "[error] METHOD path: ..." (src/shared/http/errorHandler.ts).
  pattern = "\"[error]\""
  metric_transformation {
    namespace = var.project
    name      = "ApiErrors"
    value     = "1"
  }
}

resource "aws_cloudwatch_log_metric_filter" "api_starts" {
  name           = "api-starts"
  log_group_name = aws_cloudwatch_log_group.app.name
  # Logged once per start (src/index.ts). A deploy starts it once; a crash loop many times.
  pattern = "\"Listening on port\""
  metric_transformation {
    namespace = var.project
    name      = "ApiStarts"
    value     = "1"
  }
}

resource "aws_cloudwatch_metric_alarm" "api_errors" {
  alarm_name          = "${var.project}-api-errors"
  alarm_description   = "5 or more API errors in 5 minutes. Logs: CloudWatch > Log groups > /posts-ai/app."
  namespace           = var.project
  metric_name         = "ApiErrors"
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 5
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alerts.arn]
}

resource "aws_cloudwatch_metric_alarm" "api_restarts" {
  alarm_name          = "${var.project}-api-restarts"
  alarm_description   = "The API started 3 or more times in 15 minutes: it is probably crashing and being restarted."
  namespace           = var.project
  metric_name         = "ApiStarts"
  statistic           = "Sum"
  period              = 900
  evaluation_periods  = 1
  threshold           = 3
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alerts.arn]
  ok_actions          = [aws_sns_topic.alerts.arn]
}

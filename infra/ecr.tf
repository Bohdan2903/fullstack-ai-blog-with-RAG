# One repository per image. Tags are git commit SHAs pushed by the deploy workflow.
resource "aws_ecr_repository" "app" {
  for_each = toset(["api", "web"])

  name                 = "${var.project}-${each.key}"
  image_tag_mutability = "MUTABLE" # a re-run of the same commit pushes the same tag again
  force_delete         = true      # terraform destroy also removes the images

  image_scanning_configuration {
    scan_on_push = true
  }
}

# Keeps storage (and cost) flat: the last 5 tagged images stay for rollbacks, untagged ones go.
resource "aws_ecr_lifecycle_policy" "app" {
  for_each   = aws_ecr_repository.app
  repository = each.value.name

  policy = jsonencode({
    rules = [
      {
        rulePriority = 1
        description  = "Drop untagged images after a day"
        selection = {
          tagStatus   = "untagged"
          countType   = "sinceImagePushed"
          countUnit   = "days"
          countNumber = 1
        }
        action = { type = "expire" }
      },
      {
        rulePriority = 2
        description  = "Keep the last 5 images"
        selection = {
          tagStatus   = "any"
          countType   = "imageCountMoreThan"
          countNumber = 5
        }
        action = { type = "expire" }
      },
    ]
  })
}

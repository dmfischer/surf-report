data "archive_file" "api" {
  type             = "zip"
  source_dir       = "${path.module}/../server/build/api"
  output_path      = "${path.module}/build/api.zip"
  output_file_mode = "0755"
}

output "api_zip" {
  value = data.archive_file.api.output_path
}
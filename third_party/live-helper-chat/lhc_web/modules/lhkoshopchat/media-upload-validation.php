<?php
/** Validate one PHP multipart file before MIME probing, hashing or creating
 * a durable media manifest. No client-provided path is ever trusted. */
function koshopValidateMediaUploadPart($part,$type,?callable $uploadedCheck=null){
    $types=array(
        'image'=>array('max'=>10485760,'mime'=>array('image/jpeg'=>'jpg','image/png'=>'png','image/gif'=>'gif','image/webp'=>'webp')),
        'video'=>array('max'=>52428800,'mime'=>array('video/mp4'=>'mp4','video/webm'=>'webm','video/quicktime'=>'mov')),
        'thumbnail'=>array('max'=>2097152,'mime'=>array('image/jpeg'=>'jpg','image/webp'=>'webp'))
    );
    $error=static fn($status,$message)=>array('ok'=>false,'status'=>$status,'message'=>$message);
    if(!is_string($type)||!isset($types[$type]))return $error(422,'暂不支持该文件类型');
    if(!is_array($part)||!is_int($part['error']??null))return $error(422,'请选择单个文件');
    if(in_array($part['error'],array(UPLOAD_ERR_INI_SIZE,UPLOAD_ERR_FORM_SIZE),true))return $error(413,'上传文件过大');
    if($part['error']!==UPLOAD_ERR_OK)return $error(422,'上传失败');
    $size=$part['size']??null;
    $name=$part['name']??null;
    $tmp=$part['tmp_name']??null;
    if(!is_int($size)||$size<1||!is_string($name)||$name===''||strlen($name)>1024||
        preg_match('//u',$name)!==1||preg_match('/[\x00-\x1f\x7f]/',$name)!==0||
        !is_string($tmp)||$tmp===''||strpos($tmp,"\0")!==false)return $error(422,'上传文件信息无效');
    if($size>$types[$type]['max'])return $error(413,$type==='image'?'图片不能超过 10MB':($type==='video'?'视频不能超过 50MB':'缩略图不能超过 2MB'));
    $uploadedCheck=$uploadedCheck??'is_uploaded_file';
    try{
        if(!$uploadedCheck($tmp))return $error(422,'无有效上传文件');
        clearstatcache(true,$tmp);
        $actual=@filesize($tmp);
        if(!is_int($actual)||$actual!==$size)return $error(422,'上传文件大小不一致');
        if(!class_exists('finfo'))return $error(503,'文件验证服务暂不可用');
        $mime=(new finfo(FILEINFO_MIME_TYPE))->file($tmp);
    }catch(Throwable $e){return $error(422,'无法校验上传文件');}
    if(!is_string($mime)||!isset($types[$type]['mime'][$mime]))return $error(422,'文件格式不支持');
    return array('ok'=>true,'file'=>$part,'mime'=>$mime,'extension'=>$types[$type]['mime'][$mime]);
}
